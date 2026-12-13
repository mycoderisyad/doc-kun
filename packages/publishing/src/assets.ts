/// <reference lib="dom" />
import { lstat, readFile, realpath } from 'node:fs/promises';
import { isAbsolute, relative, sep } from 'node:path';
import { DocKunError, sha256, type RenderAsset, type RenderBundle } from '@doc-kun/contracts';
import { chromium, type Page } from 'playwright';
import { pngText } from './png.js';
import { checkContent } from './leakage.js';

export type Images = Map<string, Buffer>;

export async function isolatedPage<T>(work: (page: Page) => Promise<T>, timeout = 30000) {
  const browser = await chromium.launch({ timeout });
  try {
    const page = await browser.newPage({ offline: true, serviceWorkers: 'block', acceptDownloads: false });
    page.setDefaultTimeout(timeout);
    await page.route('**/*', (route) => route.abort());
    return await work(page);
  } finally {
    await browser.close();
  }
}

export function dataUri(name: string, bytes: Buffer) {
  return (
    'data:' +
    (name.toLowerCase().endsWith('.svg') ? 'image/svg+xml' : 'image/png') +
    ';base64,' +
    bytes.toString('base64')
  );
}

// Inspect as inert XML. Only static drawing primitives and local paints are portable.
async function svg(asset: RenderAsset, bytes: Buffer, bundle: RenderBundle, rasterize: boolean) {
  const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  if (/<!DOCTYPE|<\?|<!ENTITY/i.test(text.replace(/^\s*<\?xml version="1\.0"(?: encoding="UTF-8")?\?>/i, '')))
    throw new DocKunError('verification_failed', 'Unsafe SVG declaration.');
  return isolatedPage(async (page) => {
    const content = await page.evaluate((source) => {
      const doc = new DOMParser().parseFromString(source, 'image/svg+xml');
      if (doc.documentElement.localName !== 'svg') return null;
      for (const el of doc.querySelectorAll('*')) {
        if (
          el.namespaceURI !== 'http://www.w3.org/2000/svg' ||
          !/^(svg|g|defs|title|desc|rect|path|line|polyline|polygon|circle|ellipse|text|tspan|marker|clipPath|linearGradient|radialGradient|stop)$/.test(
            el.tagName,
          )
        )
          return null;
        for (const attr of el.attributes) {
          if (
            /^(on|style$|href$|src$|base$)/i.test(attr.localName) ||
            /\\|\/\*|@import|url\s*\((?!#[\w-]+\))/i.test(attr.value)
          )
            return null;
        }
      }
      return doc.documentElement.textContent;
    }, text);
    if (content === null) throw new DocKunError('verification_failed', 'Unsupported or unsafe SVG image.');
    checkContent(bundle, [text, content]);
    if (!rasterize) return bytes;
    const scale = Math.min(1, 1600 / asset.width, 2000 / asset.height);
    const width = Math.max(1, Math.round(asset.width * scale)),
      height = Math.max(1, Math.round(asset.height * scale));
    await page.setViewportSize({ width, height });
    await page.setContent(
      `<style>body{margin:0}</style><img width="${width}" height="${height}" src="${dataUri(asset.outputName, bytes)}">`,
    );
    await page.locator('img').evaluate((img) => (img as HTMLImageElement).decode());
    return page.screenshot();
  });
}

export async function loadImages(assets: RenderAsset[], bundle: RenderBundle, rasterize: boolean, assetRoot?: string) {
  const images: Images = new Map();
  if (!bundle.assets.length) return images;
  if (!assetRoot) throw new DocKunError('invalid_input', 'An asset root is required for bundles with assets.');
  const root = await realpath(assetRoot);
  const names = new Set<string>();
  for (const asset of assets) {
    const { sourceFile, outputName: name, mediaType } = asset;
    const png = mediaType === 'image/png';
    if (
      !isAbsolute(sourceFile) ||
      !name.toLowerCase().endsWith(png ? '.png' : '.svg') ||
      names.has(name.toLowerCase()) ||
      name
        .split('/')
        .some(
          (s) =>
            !/^[\p{L}\p{N}_. -]+$/u.test(s) || /[. ]$/.test(s) || /^(con|prn|aux|nul|com\d|lpt\d)(?:\.|$)/i.test(s),
        )
    )
      throw new DocKunError('invalid_input', 'Invalid or conflicting image path.');
    names.add(name.toLowerCase());
    const file = await realpath(sourceFile);
    const path = relative(root, file);
    if (!path || path === '..' || path.startsWith('..' + sep) || isAbsolute(path))
      throw new DocKunError('invalid_input', 'Image is outside the asset root.');
    const stat = await lstat(file);
    if (!stat.isFile() || stat.size > 64 * 1024 * 1024)
      throw new DocKunError('invalid_input', 'Expected a regular image up to 64 MiB.');
    const bytes = await readFile(file);
    if (asset.capture && sha256(bytes) !== asset.capture.annotatedHash)
      throw new DocKunError('verification_failed', 'Capture hash mismatch.');
    if (png) checkContent(bundle, pngText(bytes));
    images.set(name, png ? bytes : await svg(asset, bytes, bundle, rasterize));
  }
  return images;
}

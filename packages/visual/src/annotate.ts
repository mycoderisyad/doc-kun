import type { Browser } from 'playwright';
import { DocKunError, type BoxGeometry } from '@doc-kun/contracts';
import { launchChromium } from './browser.js';
import { placeMarkers, type PlacedMarker } from './markers.js';
import { readPngInfo } from './png.js';

export type AnnotationStyle = 'box' | 'arrow' | 'number' | 'combined';

export interface AnnotateOptions {
  style: AnnotationStyle;
  accent?: string;
  imageWidth: number;
  imageHeight: number;
  viewportWidth: number;
}

const HEX_COLOR_RE = /^#[0-9a-fA-F]{6}$/;
const DEFAULT_ACCENT = '#c81e1e';

function escapeXml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function relativeLuminance(hex: string): number {
  const r = Number.parseInt(hex.slice(1, 3), 16) / 255;
  const g = Number.parseInt(hex.slice(3, 5), 16) / 255;
  const b = Number.parseInt(hex.slice(5, 7), 16) / 255;
  const lin = (c: number): number => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
}

function contrastColors(accent: string): { halo: string; badgeText: string } {
  const lum = relativeLuminance(accent);
  return {
    halo: lum > 0.45 ? '#0f172a' : '#ffffff',
    badgeText: lum > 0.45 ? '#0f172a' : '#ffffff',
  };
}

function formatNum(n: number): string {
  return Number(n.toFixed(2)).toString();
}

function buildArrowElements(marker: PlacedMarker, accent: string, halo: string): string {
  const dx = marker.targetX - marker.arrowStartX;
  const dy = marker.targetY - marker.arrowStartY;
  const len = Math.hypot(dx, dy);
  if (len < 4) return '';

  const ux = dx / len;
  const uy = dy / len;
  const headLen = Math.min(10, len * 0.6);
  const headHalfWidth = 5;

  const baseX = marker.targetX - ux * headLen;
  const baseY = marker.targetY - uy * headLen;
  const perpX = -uy * headHalfWidth;
  const perpY = ux * headHalfWidth;

  const p1x = baseX + perpX;
  const p1y = baseY + perpY;
  const p2x = baseX - perpX;
  const p2y = baseY - perpY;

  const points = `${formatNum(marker.targetX)},${formatNum(marker.targetY)} ${formatNum(p1x)},${formatNum(p1y)} ${formatNum(p2x)},${formatNum(p2y)}`;

  return [
    `<line x1="${formatNum(marker.arrowStartX)}" y1="${formatNum(marker.arrowStartY)}" x2="${formatNum(baseX)}" y2="${formatNum(baseY)}" stroke="${halo}" stroke-width="5" stroke-linecap="round" />`,
    `<polygon points="${points}" fill="${halo}" stroke="${halo}" stroke-width="2" stroke-linejoin="round" />`,
    `<line x1="${formatNum(marker.arrowStartX)}" y1="${formatNum(marker.arrowStartY)}" x2="${formatNum(baseX)}" y2="${formatNum(baseY)}" stroke="${accent}" stroke-width="3" stroke-linecap="round" />`,
    `<polygon points="${points}" fill="${accent}" />`,
  ].join('\n  ');
}

export function buildAnnotationSvg(
  boxes: ReadonlyArray<BoxGeometry>,
  opts: AnnotateOptions,
): { svg: string; markers: PlacedMarker[] } {
  const accent = opts.accent ?? DEFAULT_ACCENT;
  if (!HEX_COLOR_RE.test(accent)) {
    throw new DocKunError('invalid_input', `Invalid accent hex color: ${accent}`);
  }
  if (opts.viewportWidth <= 0 || opts.imageWidth <= 0 || opts.imageHeight <= 0) {
    throw new DocKunError('invalid_input', 'Image and viewport dimensions must be positive');
  }

  const scale = opts.imageWidth / opts.viewportWidth;
  const scaledBoxes: BoxGeometry[] = boxes.map((b) => ({
    elementId: b.elementId,
    x: b.x * scale,
    y: b.y * scale,
    width: b.width * scale,
    height: b.height * scale,
    number: b.number,
  }));

  const markers = placeMarkers(scaledBoxes, {
    width: opts.imageWidth,
    height: opts.imageHeight,
    padding: 6 * scale,
    markerRadius: Math.max(11, Math.round(14 * scale)),
    gap: Math.max(8, Math.round(12 * scale)),
  });

  const { halo, badgeText } = contrastColors(accent);
  const drawBox = opts.style === 'box' || opts.style === 'combined';
  const drawArrow = opts.style === 'arrow' || opts.style === 'combined';
  const drawNumber = opts.style === 'number' || opts.style === 'combined';

  const parts: string[] = [];

  for (const m of markers) {
    const r = m.paddedBox;
    if (drawBox) {
      parts.push(
        `<rect x="${formatNum(r.x)}" y="${formatNum(r.y)}" width="${formatNum(r.width)}" height="${formatNum(r.height)}" rx="4" fill="none" stroke="${halo}" stroke-width="5" />`,
      );
      parts.push(
        `<rect x="${formatNum(r.x)}" y="${formatNum(r.y)}" width="${formatNum(r.width)}" height="${formatNum(r.height)}" rx="4" fill="none" stroke="${accent}" stroke-width="3" />`,
      );
    }
    if (drawArrow) {
      const arrowSvg = buildArrowElements(m, accent, halo);
      if (arrowSvg) parts.push(arrowSvg);
    }
    if (drawNumber) {
      const label = escapeXml(String(m.number));
      const fontSize = Math.max(12, Math.round(m.radius * 0.95));
      parts.push(
        `<circle cx="${formatNum(m.cx)}" cy="${formatNum(m.cy)}" r="${formatNum(m.radius)}" fill="${accent}" stroke="${halo}" stroke-width="3" />`,
      );
      parts.push(
        `<text x="${formatNum(m.cx)}" y="${formatNum(m.cy)}" text-anchor="middle" dominant-baseline="central" fill="${badgeText}" font-family="system-ui, -apple-system, Segoe UI, Roboto, sans-serif" font-size="${fontSize}" font-weight="700">${label}</text>`,
      );
    }
  }

  const svg = [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${opts.imageWidth}" height="${opts.imageHeight}" viewBox="0 0 ${opts.imageWidth} ${opts.imageHeight}">`,
    ...parts.map((p) => `  ${p}`),
    '</svg>',
  ].join('\n');

  return { svg, markers };
}

/**
 * Composites the deterministic SVG overlay onto rawPng using a fresh isolated page
 * on the supplied Playwright browser without mutating rawPng.
 */
export async function annotateWithBrowser(
  browser: Browser,
  rawPng: Buffer,
  boxes: ReadonlyArray<BoxGeometry>,
  opts: AnnotateOptions,
): Promise<Buffer> {
  const pngInfo = readPngInfo(rawPng);
  if (pngInfo.width !== opts.imageWidth || pngInfo.height !== opts.imageHeight) {
    throw new DocKunError(
      'invalid_input',
      `Raw PNG dimensions (${pngInfo.width}x${pngInfo.height}) do not match expected (${opts.imageWidth}x${opts.imageHeight})`,
    );
  }

  if (boxes.length === 0) {
    return Buffer.from(rawPng);
  }

  const { svg } = buildAnnotationSvg(boxes, opts);
  const rawDataUrl = `data:image/png;base64,${rawPng.toString('base64')}`;
  const svgDataUrl = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;

  const context = await browser.newContext({
    viewport: { width: opts.imageWidth, height: opts.imageHeight },
    deviceScaleFactor: 1,
    acceptDownloads: false,
    serviceWorkers: 'block',
  });
  try {
    await context.route('**/*', async (route) => {
      const url = route.request().url();
      if (url.startsWith('data:')) {
        await route.continue();
      } else {
        await route.abort('blockedbyclient');
      }
    });
    const page = await context.newPage();
    const html = `<!doctype html><html><body style="margin:0">
<canvas id="c" width="${opts.imageWidth}" height="${opts.imageHeight}"></canvas>
<div id="out"></div>
<script>
(async () => {
  const load = (src) => new Promise((res, rej) => {
    const img = new Image();
    img.onload = () => res(img);
    img.onerror = () => rej(new Error('Image load failed'));
    img.src = src;
  });
  const [baseImg, overlayImg] = await Promise.all([
    load(${JSON.stringify(rawDataUrl)}),
    load(${JSON.stringify(svgDataUrl)})
  ]);
  const canvas = document.getElementById('c');
  const ctx = canvas.getContext('2d');
  ctx.drawImage(baseImg, 0, 0);
  ctx.drawImage(overlayImg, 0, 0);
  const out = document.getElementById('out');
  out.setAttribute('data-png', canvas.toDataURL('image/png'));
  out.setAttribute('data-ready', 'true');
})().catch((err) => {
  const out = document.getElementById('out');
  out.setAttribute('data-error', String(err));
  out.setAttribute('data-ready', 'error');
});
</script>
</body></html>`;

    await page.setContent(html);
    const outLocator = page.locator('#out[data-ready]');
    await outLocator.waitFor({ state: 'attached', timeout: 15_000 });
    const status = await outLocator.getAttribute('data-ready');
    if (status !== 'true') {
      const errMsg = await outLocator.getAttribute('data-error');
      throw new DocKunError('internal', `Annotation compositor failed: ${errMsg ?? 'unknown error'}`);
    }
    const outputDataUrl = await outLocator.getAttribute('data-png');
    const prefix = 'data:image/png;base64,';
    if (!outputDataUrl || !outputDataUrl.startsWith(prefix)) {
      throw new DocKunError('internal', 'Unexpected canvas PNG output');
    }
    return Buffer.from(outputDataUrl.slice(prefix.length), 'base64');
  } finally {
    await context.close();
  }
}

/**
 * Generates a deterministic SVG annotation overlay and composites it onto rawPng
 * via an isolated headless Chromium canvas without mutating rawPng.
 */
export async function annotate(
  rawPng: Buffer,
  boxes: ReadonlyArray<BoxGeometry>,
  opts: AnnotateOptions,
): Promise<Buffer> {
  const pngInfo = readPngInfo(rawPng);
  if (pngInfo.width !== opts.imageWidth || pngInfo.height !== opts.imageHeight) {
    throw new DocKunError(
      'invalid_input',
      `Raw PNG dimensions (${pngInfo.width}x${pngInfo.height}) do not match expected (${opts.imageWidth}x${opts.imageHeight})`,
    );
  }

  if (boxes.length === 0) {
    return Buffer.from(rawPng);
  }

  const browser = await launchChromium();
  try {
    return await annotateWithBrowser(browser, rawPng, boxes, opts);
  } finally {
    await browser.close();
  }
}

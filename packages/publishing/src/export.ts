import type { MarkdownGuide } from './markdown.js';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { z } from 'zod';
import {
  Audience,
  Format,
  DocKunError,
  RenderBundle,
  RenderedArtifact,
  RepoPath,
  Sha256Hex,
  sha256,
} from '@doc-kun/contracts';
import { managed, publishAtomically } from './files.js';
import { checkContent, requireSafe, scanClientLeakage } from './leakage.js';
import { prepare, type Guide } from './model.js';
import { loadImages, type Images } from './assets.js';

const RenderOptions = z.strictObject({
  /** Trusted filesystem root supplied by the caller, required when the bundle has assets. */
  assetRoot: z.string().min(1).optional(),
});
export type RenderOptions = z.infer<typeof RenderOptions>;
const PdfOptions = RenderOptions.extend({ timeoutMs: z.int().positive().max(120000).optional() });
export type PdfOptions = z.infer<typeof PdfOptions>;

const manifestName = 'manifest.public.json';
const record = z.strictObject({
  audience: Audience,
  locale: z.string(),
  format: Format,
  draft: z.boolean(),
  files: z.array(RepoPath),
});
const Manifest = z.strictObject({
  schemaVersion: z.literal(1),
  snapshot: RenderBundle.shape.snapshot.omit({ id: true }).extend({ fingerprint: Sha256Hex }),
  generatedAt: RenderBundle.shape.generatedAt,
  formats: z.array(Format),
  limitations: z.array(z.string()),
  artifacts: z.array(record),
  files: z.record(RepoPath, Sha256Hex),
});

async function loadPrevious(out: string, manifest: z.infer<typeof Manifest>, stage: string, replace: string) {
  const current = await managed(out);
  if (!current) return;
  const bytes = await readFile(join(out, manifestName)).catch(() => undefined);
  const conflict = () => new DocKunError('conflict', 'Use a separate export directory for each snapshot.');
  if (!bytes) throw conflict();
  const old = Manifest.parse(JSON.parse(bytes.toString()));
  if (
    JSON.stringify(old.snapshot) !== JSON.stringify(manifest.snapshot) ||
    (old.snapshot.dirty && old.generatedAt !== manifest.generatedAt)
  )
    throw conflict();
  const owned = new Set(old.artifacts.flatMap((a) => a.files));
  for (const [name, hash] of Object.entries(current.files)) {
    if (name !== manifestName && (!owned.has(name) || hash !== old.files[name])) throw conflict();
  }
  for (const item of old.artifacts) {
    if (item.files.includes(replace)) continue;
    manifest.artifacts.push(item);
    for (const name of item.files) {
      if (!current.files[name]) throw conflict();
      const file = await readFile(join(out, name));
      if (sha256(file) !== current.files[name]) throw conflict();
      await mkdir(dirname(join(stage, name)), { recursive: true });
      await writeFile(join(stage, name), file, { flag: 'wx' });
      manifest.files[name] = current.files[name];
    }
  }
}

function pathFor(bundle: RenderBundle, format: Format) {
  const { audience, locale } = bundle;
  switch (format) {
    case 'md':
      return audience + '/markdown/index.md';
    case 'html':
      return audience + '/site/index.html';
    default:
      return `${audience}/${audience === 'user' ? 'User-Manual' : 'Developer-Guide'}-${locale}.${format}`;
  }
}

export async function output(
  input: RenderBundle,
  outDir: string,
  format: Format,
  options: RenderOptions,
  render: (guide: Guide, images: Images) => Promise<Buffer> | string | MarkdownGuide,
): Promise<RenderedArtifact> {
  const bundle = RenderBundle.parse(input);
  const { assetRoot } = (format === 'pdf' ? PdfOptions : RenderOptions).parse(options);
  const {
    audience,
    locale,
    generatedAt,
    snapshot: { ref, commitSha, dirty },
  } = bundle;
  if (audience === 'agent' && format !== 'md')
    throw new DocKunError('unsupported', 'Agent output supports Markdown only.');
  const guide = prepare(bundle);
  checkContent(bundle, guide.view);
  const images = await loadImages(guide.assets, bundle, format === 'docx', assetRoot);
  const artifactPath = pathFor(bundle, format);
  const rendered = await render(guide, images);
  const data = typeof rendered === 'string' || Buffer.isBuffer(rendered) ? rendered : rendered.index;
  const out = resolve(outDir);
  await mkdir(dirname(out), { recursive: true });
  const stage = await mkdtemp(join(dirname(out), '.doc-kun-stage-'));
  try {
    const manifest: z.infer<typeof Manifest> = {
      schemaVersion: 1,
      snapshot: { ref, commitSha, dirty, fingerprint: sha256(bundle.snapshot.id) },
      generatedAt,
      formats: [],
      limitations: bundle.coverage.limitations,
      artifacts: [],
      files: {},
    };
    await loadPrevious(out, manifest, stage, artifactPath);
    const files: string[] = [];
    async function emit(name: string, content: Buffer | string) {
      const dest = join(stage, name);
      await mkdir(dirname(dest), { recursive: true });
      await writeFile(dest, content, { flag: 'wx' });
      manifest.files[name] = sha256(content);
      files.push(name);
    }
    await emit(artifactPath, data);
    if (format === 'md' || format === 'html') {
      const prefix = artifactPath.slice(0, artifactPath.lastIndexOf('/') + 1);
      if (typeof rendered !== 'string' && !Buffer.isBuffer(rendered)) {
        for (const [name, text] of rendered.pages) await emit(prefix + name, text);
      }
      for (const [name, bytes] of images) await emit(prefix + name, bytes);
    }
    manifest.artifacts.push({ audience, format, locale, draft: guide.view.draft, files });
    manifest.formats = [...new Set(manifest.artifacts.map((a) => a.format))];
    const hasUser = manifest.artifacts.some((a) => a.audience === 'user');
    checkContent(hasUser ? { ...bundle, audience: 'user' } : bundle, manifest);
    await writeFile(join(stage, manifestName), JSON.stringify(Manifest.parse(manifest), null, 2), { flag: 'wx' });
    if (audience === 'user') {
      const userFiles = manifest.artifacts.filter((a) => a.audience === 'user').flatMap((a) => a.files);
      requireSafe(
        await scanClientLeakage(
          [...userFiles, manifestName].map((f) => join(stage, f)),
          bundle,
        ),
      );
    }
    const result = RenderedArtifact.parse({
      format,
      artifactPath,
      files: [...files, manifestName, '.doc-kun-export.json'],
      artifactHash: sha256(data),
      warnings: guide.warnings,
    });
    await publishAtomically(stage, out);
    return result;
  } finally {
    await rm(stage, { recursive: true, force: true });
  }
}

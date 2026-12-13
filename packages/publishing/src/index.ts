import type { RenderBundle, RenderedArtifact } from '@doc-kun/contracts';
import { word } from './docx.js';
import { output, type RenderOptions, type PdfOptions } from './export.js';
import { html } from './html.js';
import { markdown } from './markdown.js';
import { printPdf } from './pdf.js';

export { publishAtomically } from './files.js';
export { LOCAL_PATH_START, scanClientLeakage, type LeakageReport } from './leakage.js';
export type { RenderOptions, PdfOptions } from './export.js';

export function renderMarkdown(
  bundle: RenderBundle,
  outDir: string,
  opts: RenderOptions = {},
): Promise<RenderedArtifact> {
  return output(bundle, outDir, 'md', opts, (guide) => markdown(guide.view));
}
export function renderHtmlSite(
  bundle: RenderBundle,
  outDir: string,
  opts: RenderOptions = {},
): Promise<RenderedArtifact> {
  return output(bundle, outDir, 'html', opts, (guide) => html(guide.view));
}
export function renderPdf(bundle: RenderBundle, outDir: string, opts: PdfOptions = {}): Promise<RenderedArtifact> {
  return output(bundle, outDir, 'pdf', opts, (guide, images) => printPdf(bundle, guide.view, images, opts));
}
export function renderDocx(bundle: RenderBundle, outDir: string, opts: RenderOptions = {}): Promise<RenderedArtifact> {
  return output(bundle, outDir, 'docx', opts, word);
}
export { manualPreview } from './preview.js';

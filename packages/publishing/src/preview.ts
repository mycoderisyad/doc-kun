import { ManualPreview, RenderBundle } from '@doc-kun/contracts';
import { loadImages } from './assets.js';
import { checkContent } from './leakage.js';
import { prepare } from './model.js';

/** Share the export gates and observed label substitution. Do not return the internal render bundle. */
export async function manualPreview(input: RenderBundle, assetRoot: string): Promise<ManualPreview> {
  const bundle = RenderBundle.extend({ audience: RenderBundle.shape.audience.extract(['user']) }).parse(input);
  const { view, assets } = prepare(bundle);
  checkContent(bundle, view);
  await loadImages(assets, bundle, false, assetRoot);
  const byName = new Map(assets.map((asset) => [asset.outputName, asset.capture]));
  const chapters = view.chapters.flatMap((chapter, i) => {
    const section = bundle.sections[i];
    const original = section?.blocks.find((b) => b.kind === 'steps');
    const projected = chapter.blocks.find((b) => b.kind === 'steps');
    // Never shift screenshot numbers past a withheld or missing step.
    if (
      section?.publicationState !== 'verified' ||
      !original ||
      !projected ||
      original.stepIds.length !== projected.items.length
    )
      return [];
    const latest = bundle.journeyRuns
      .filter((r) => r.journeyId === original.journeyId && r.snapshotId === bundle.snapshot.id)
      .sort((a, b) => b.finishedAt.localeCompare(a.finishedAt))[0];
    if (latest?.status !== 'passed') return [];
    const steps = projected.items.map((text, index) => ({
      text,
      images: chapter.blocks.flatMap((block) => {
        if (block.kind !== 'asset') return [];
        const cap = byName.get(block.name);
        if (!cap || cap.journeyRunId !== latest.id || cap.stepId !== original.stepIds[index]) return [];
        return [{ assetId: cap.id, alt: block.alt, phase: cap.capturePhase }];
      }),
    }));
    return [{ title: chapter.title, steps }];
  });
  const { title, locale, version, draft, clientName } = view;
  return ManualPreview.parse({ title, locale, version, draft, clientName, chapters });
}

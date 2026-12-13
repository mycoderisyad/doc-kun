import {
  DocKunError,
  type RenderBundle,
  type DocBlock,
  type Journey,
  type JourneyStep,
  type RenderAsset,
  type RenderEvidence,
  type StepResult,
} from '@doc-kun/contracts';

export type Reference = { text: string; link?: string; excerpt?: string };
export type Diagram = {
  kind: 'graph';
  nodes: { label: string; target: string; refs: Reference[] }[];
  edges: { from: number; to: number; relation: string; status: 'observed' | 'inferred' | 'unverified' }[];
};
export type Block =
  | { kind: 'paragraph'; heading?:string; text: string; inferred: boolean; limitations: string[]; refs: Reference[] }
  | { kind: 'code'; heading?: string; text: string; language: string; refs: Reference[] }
  /** `numbers` holds each item's position in its journey, matching `step` on capture blocks. */
  | { kind: 'steps'; items: string[]; numbers: number[] }
  /** `step` and `result` tie a capture to its instruction so print can place it beside that step. */
  | { kind: 'asset'; name: string; caption: string; alt: string; label: string; step?: number; result?: boolean }
  | Diagram;
export type Guide = ReturnType<typeof prepare>;

function reference(ev: RenderEvidence): Reference {
  const { path, lineStart, lineEnd, permalink, commitSha } = ev;
  const span = lineStart ? `:${lineStart}${lineEnd && lineEnd !== lineStart ? '-' + lineEnd : ''}` : '';
  const text = (path ?? ev.id) + span + (commitSha ? ' @ ' + commitSha.slice(0,12) : '');
  const url = permalink && URL.canParse(permalink) ? new URL(permalink) : undefined;
  const link = url?.protocol === 'https:' && !url.username && !url.password ? url.href : undefined;
  return { text, ...(link ? { link } : {}), ...(ev.excerpt ? { excerpt: ev.excerpt } : {}) };
}

function instruction(journey: Journey, step: JourneyStep, label: string | null) {
  const { action, instructionDraft: draft } = step;
  if (action.kind === 'navigate' || !label) return draft;
  if (draft.includes('{control}')) return draft.replace(/\{\{control\}\}|\{control\}/g, () => label);
  const target = journey.targets.find((t) => t.id === action.targetId);
  const locator = target?.locator;
  const name = locator?.by === 'role' ? locator.name : locator?.by === 'testId' ? undefined : locator?.value;
  // Replace the entire quoted control. Fill/select instructions may also quote a value.
  const quoted = /"[^"]+"|“[^”]+”|'[^']+'|‘[^’]+’/g;
  for (const [text] of draft.matchAll(quoted)) {
    if (action.kind !== 'click') {
      if (text.slice(1, -1) === journey.fixtureValues[action.fixtureValueId]) continue;
      if (![label, name, target?.description].some((s) => s && text.includes(s))) continue;
    }
    return draft.replace(text, () => text.slice(0, 1) + label + text.slice(-1));
  }
  for (const old of [name, target?.description]) {
    if (old && old !== label && draft.includes(old) && !draft.includes(label))
      return draft.replaceAll(old, () => label);
  }
  if (action.kind === 'click' && /^(?:en|id)\b/i.test(journey.locale))
    return (journey.locale.startsWith('id') ? 'Klik ' : 'Click ') + label + '.';
  if (draft === label) return draft;
  return draft ? `${draft} (${label})` : label;
}

function verifiedStep(result: StepResult | undefined): result is StepResult {
  return result?.status === 'passed' && result.assertions.length > 0 && result.assertions.every((a) => a.passed);
}

function safeVersionHref(href: string, audience: RenderBundle['audience']) {
  if (!/^(?!\/)[A-Za-z0-9._/-]+\.html?(?:#[\w-]+)?$/i.test(href)) return false;
  if (!href.split('/').includes('..')) return true;
  // Only core's sibling release links can walk up from <version>/<audience>/site/.
  const sibling = /^\.\.\/\.\.\/\.\.\/([A-Za-z0-9._-]{1,64})\/([a-z]+)\/site\/index\.html$/.exec(href);
  return !!sibling && sibling[1] !== '.' && sibling[1] !== '..' && sibling[2] === audience;
}

/** Sidebar group of a chapter, the same grouping Studio's documentation sidebar uses. */
export function chapterGroup(stableKey: string, audience: RenderBundle['audience']): string {
  if (audience === 'user') return 'Walkthroughs';
  if (audience === 'agent') return 'Context';
  if (stableKey.startsWith('dev:03-example-')) return 'Examples';
  if (['dev:architecture', 'dev:history', 'dev:tests', 'dev:ui', 'dev:notes'].includes(stableKey)) return 'Reference';
  if (stableKey.startsWith('dev:module:')) return 'Modules';
  if (stableKey.startsWith('dev:feature:')) return 'Features';
  return 'Guide';
}

function byId<T extends { id: string }>(records: T[]) {
  const map = new Map(records.map((r) => [r.id, r]));
  if (map.size !== records.length) throw new DocKunError('invalid_input', 'Duplicate record identifier.');
  return map;
}

export function prepare(bundle: RenderBundle) {
  const { audience, snapshot, sections, branding, locale } = bundle;
  if (!/^[a-zA-Z]{2,8}(?:[-_][a-zA-Z0-9]{1,8})*$/.test(locale))
    throw new DocKunError('invalid_input', 'Invalid locale.');
  const developer = audience === 'developer';
  const warnings: string[] = [];
  const claims = byId(bundle.claims),
    evidence = byId(bundle.evidence),
    assets = byId(bundle.assets),
    journeys = byId(bundle.journeys),
    runs = byId(bundle.journeyRuns);
  const nodes = byId(bundle.graph.nodes),
    edges = byId(bundle.graph.edges);
  const refs = (ids: string[]) =>
    developer
      ? [...new Set(ids)].flatMap((id) => {
          const ev = evidence.get(id);
          return ev ? [reference(ev)] : [];
        })
      : [];
  const selected = sections.filter(
    (s) =>
      s.audience === audience &&
      s.snapshotId === snapshot.id &&
      (s.publicationState === 'draft' || s.publicationState === 'verified'),
  );
  if (selected.length !== sections.length)
    warnings.push('Excluded sections outside the selected audience, snapshot or publication state.');
  const anchor = (i: number) => 'section-' + (i + 1);
  const version = snapshot.ref || snapshot.commitSha || bundle.generatedAt;
  const images = new Map<string, RenderAsset>();
  function includeImage(asset: RenderAsset) {
    const existing = images.get(asset.outputName);
    if (existing && existing.id !== asset.id) throw new DocKunError('invalid_input', 'Duplicate asset output name.');
    images.set(asset.outputName, asset);
  }
  const skip = (message: string): undefined => {
    warnings.push(message);
    return undefined;
  };
  function project(block: DocBlock, index: number): Block | undefined {
    switch (block.kind) {
      case 'paragraph': {
        const rows = block.claimIds.map((id) => claims.get(id));
        const invalid = rows.filter(
          (c) => !c || c.status === 'unverified' || c.status === 'rejected' || (!developer && c.status === 'inferred'),
        );
        if (invalid.length)
          return skip('Withheld paragraph with ' + invalid.map((c) => c?.status ?? 'missing').join(', ') + ' claims.');
        const ids = rows.flatMap((c) => c?.evidenceIds ?? []);
        if (rows.some((c) => !c?.evidenceIds.length) || (developer && ids.some((id) => !evidence.has(id))))
          return skip('Withheld paragraph with incomplete evidence.');
        return {
          kind: block.kind,
          text: block.text,
          ...(block.heading && developer ? {heading:block.heading}:{}),
          inferred: rows.some((c) => c?.status === 'inferred'),
          limitations: rows.flatMap((c) => c?.limitations ?? []),
          refs: refs(ids),
        };
      }
      case 'code': {
        if (!developer) return;
        const text = evidence.get(block.evidenceId)?.excerpt;
        if (!text) return skip('Withheld code without an excerpt.');
        return { kind: block.kind, ...(block.heading ? { heading: block.heading } : {}), text, language: block.language, refs: refs([block.evidenceId]) };
      }
      case 'steps': {
        const journey = journeys.get(block.journeyId);
        const run = bundle.journeyRuns
          .filter((r) => r.journeyId === block.journeyId && r.snapshotId === snapshot.id)
          .sort((a, b) => Date.parse(b.finishedAt) - Date.parse(a.finishedAt))[0];
        if (!journey || journey.snapshotId !== snapshot.id || journey.locale !== locale || run?.status !== 'passed')
          return skip('Withheld journey without a matching passed run.');
        const kept = block.stepIds.flatMap((id) => {
          const step = journey.steps.find((s) => s.id === id),
            result = run.steps.find((s) => s.stepId === id);
          if (!step || !verifiedStep(result)) return [];
          const text = instruction(journey, step, result.observedLabel);
          const results = step.assertAfter.flatMap(a => a.kind === 'text' && a.expected &&
            !journey.sensitiveFixtureValueIds?.length && result.assertions.some(r =>
              r.kind==='text' && r.passed && r.detail===a.targetId+' matches expected text')
              ? [a.expected] : []);
          const outcome = results.length ? (locale.startsWith('id') ? ' Contoh hasil. ' : ' Example result. ') + results.join(' ') : '';
          return text ? [{ text: text + outcome, number: journey.steps.indexOf(step) + 1 }] : [];
        });
        const items = kept.map((k) => k.text);
        if (items.length !== block.stepIds.length) warnings.push('Withheld steps without passed results.');
        return items.length ? { kind: block.kind, items, numbers: kept.map((k) => k.number) } : undefined;
      }
      case 'asset': {
        const asset = assets.get(block.assetId);
        if (!asset) return skip('Withheld missing asset.');
        const cap = asset.capture;
        if (asset.label === 'observed_ui' && !cap) return skip('Withheld observed UI without a capture record.');
        if (
          cap &&
          (cap.id !== asset.id || cap.snapshotId !== snapshot.id || cap.status !== 'observed' || cap.locale !== locale)
        )
          return skip('Withheld capture with mismatched provenance.');
        let alt = block.alt;
        let caption = block.caption || asset.caption;
        let placement: { step: number; result: boolean } | undefined;
        if (cap) {
          const run = runs.get(cap.journeyRunId);
          const result = run?.steps.find((s) => s.stepId === cap.stepId);
          if (
            run?.snapshotId !== snapshot.id ||
            run.status !== 'passed' ||
            !verifiedStep(result) ||
            !result.assetIds.includes(asset.id)
          )
            return skip('Withheld capture without a matching passed result.');
          // Core reuses the instruction draft in captions and alt text.
          const journey = journeys.get(run.journeyId);
          const step = journey?.steps.find((s) => s.id === cap.stepId);
          if (journey && step?.instructionDraft && result.observedLabel) {
            const text = instruction(journey, step, result.observedLabel);
            alt = alt.replace(step.instructionDraft, () => text);
            caption = caption.replace(step.instructionDraft, () => text);
          }
          if (audience === 'user' && journey && step) {
            const number = journey.steps.indexOf(step) + 1;
            placement = { step: number, result: cap.capturePhase === 'after' };
            const id = locale.startsWith('id');
            caption = cap.capturePhase === 'after'
              ? (id ? 'Hasil langkah ' : 'Result of step ') + number
              : (id ? 'Langkah ' : 'Step ') + number + ' · ' + caption;
          }
        } else {
          const linked = bundle.journeyRuns.filter((r) => r.steps.some((s) => s.assetIds.includes(asset.id)));
          if (
            linked.length &&
            !linked.some(
              (r) =>
                r.snapshotId === snapshot.id &&
                r.status === 'passed' &&
                r.steps.some((s) => s.assetIds.includes(asset.id) && verifiedStep(s)),
            )
          )
            return skip('Withheld linked asset without a matching passed result.');
        }
        includeImage(asset);
        const label = {
          observed_ui: 'Observed UI, version ' + version,
          component_preview: 'Component preview, fixture data',
          code_diagram: 'Code-derived diagram — runtime unverified',
        }[asset.label];
        return {
          kind: block.kind,
          name: asset.outputName,
          alt,
          caption,
          label,
          ...placement,
        };
      }
      case 'graph': {
        const positions = new Map<string, number>();
        const visible = block.nodeIds.flatMap((id) => {
          const node = nodes.get(id);
          if (!node || node.snapshotId !== snapshot.id || positions.has(id)) return [];
          positions.set(id, positions.size);
          let match = selected.findIndex((s) => s.stableKey === node.stableKey || s.id === node.stableKey);
          const chapterKey=node.stableKey.startsWith('symbol:')?'module:'+node.stableKey.slice(7).split('#')[0]:node.stableKey;
          if(match<0)match=selected.findIndex(s=>s.stableKey==='dev:'+chapterKey);
          if (match < 0) match = selected.findIndex((s) => s.dependencyIds.includes(id) || s.dependencyIds.includes(node.stableKey));
          return [{ label: node.label, target: anchor(match < 0 ? index : match), refs: refs(node.evidenceIds) }];
        });
        const links: Diagram['edges'] = [];
        for (const id of block.edgeIds) {
          const edge = edges.get(id);
          if (!edge || edge.snapshotId !== snapshot.id || edge.status === 'rejected') continue;
          if (audience === 'user' && edge.status === 'unverified') continue;
          const from = positions.get(edge.from),
            to = positions.get(edge.to);
          if (from !== undefined && to !== undefined)
            links.push({ from, to, relation: edge.relation, status: edge.status });
        }
        return visible.length ? { kind: block.kind, nodes: visible, edges: links } : undefined;
      }
    }
  }
  const chapters = selected.map((s, i) => ({
    anchor: anchor(i),
    title: s.title,
    group: chapterGroup(s.stableKey, audience),
    draft: s.publicationState === 'draft',
    blocks: s.blocks.flatMap((block) => project(block, i) ?? []),
  }));
  const { projectName, clientName, accentColor, supportContact, footerText } = branding;
  // Resolve logos only through approved RenderAssets. The bundle has no filesystem project root.
  const logo = branding.logoPath && bundle.assets.find((a) => a.outputName === branding.logoPath);
  if (logo) {
    if (logo.capture || logo.label === 'observed_ui')
      throw new DocKunError('invalid_input', 'A capture cannot be used as a brand logo.');
    includeImage(logo);
  } else if (branding.logoPath) warnings.push('Logo omitted. Supply a matching approved image asset.');
  const versions = bundle.versions.filter((v) => safeVersionHref(v.href, audience));
  if (versions.length !== bundle.versions.length) warnings.push('Skipped unsafe version links.');
  const view = {
    title: bundle.title,
    locale,
    audience,
    developer,
    version,
    // A commit names source history, so only the developer guide prints it.
    commit: developer ? snapshot.commitSha?.slice(0, 9) : undefined,
    generatedAt: bundle.generatedAt,
    projectName,
    clientName,
    accentColor,
    supportContact,
    footerText,
    logo: logo ? logo.outputName : undefined,
    versions,
    chapters,
    limitations: audience === 'user'
      ? [locale.startsWith('id')
        ? 'Panduan ini hanya mencakup langkah yang diuji pada versi yang ditampilkan.'
        : 'This guide covers only the steps tested on the version shown.']
      : bundle.coverage.limitations,
    draft: bundle.draft || snapshot.dirty || chapters.some((c) => c.draft),
  };
  return { view, warnings, assets: [...images.values()] };
}
export type View = Guide['view'];

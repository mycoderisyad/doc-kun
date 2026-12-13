// TEST DATA only. This synthetic bundle never supplies product output.
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { sha256, type Audience, type RenderBundle } from '@doc-kun/contracts';

export async function testData(dir: string, audience: Audience = 'user'): Promise<RenderBundle> {
  const sourceFile = join(dir, 'sample.png');
  const png = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
    'base64',
  );
  await writeFile(sourceFile, png);
  const snapshotId = 'snap_abcdef';
  const evidenceIds = ['ev_abcdef'];
  const generatedAt = '2026-12-12T00:00:00Z';
  const journeyId = 'jrn_abcdef';
  const assetId = 'asset_abcdef';
  const claims = (['observed', 'inferred', 'unverified', 'rejected'] as const).map((status, i) => ({
    id: 'clm_abcdef' + i,
    statement: 'Paragraph ' + status,
    status,
    evidenceIds,
    limitations: [],
  }));
  const claimIds = claims.map((c) => c.id);
  const nodes = ['Inventory', 'Orders'].map((label, i) => ({
    id: 'node_abcdef' + i,
    snapshotId,
    stableKey: label,
    kind: 'feature' as const,
    label,
    evidenceIds,
  }));
  const edges = (['observed', 'inferred', 'unverified'] as const).map((status, i) => ({
    id: 'edge_abcdef' + i,
    snapshotId,
    from: 'node_abcdef0',
    to: 'node_abcdef1',
    relation: 'calls' as const,
    status,
    evidenceIds,
  }));
  return {
    schemaVersion: 1,
    audience,
    locale: 'en-US',
    title: 'Inventory guide',
    branding: { projectName: 'Warehouse', clientName: 'Client & Co' },
    snapshot: { id: snapshotId, ref: 'v1', commitSha: 'a'.repeat(40), dirty: false },
    generatedAt,
    coverage: {
      id: 'cov_abcdef',
      scannedFiles: 1,
      scannedBytes: 42,
      excluded: [],
      commitRange: { from: null, to: null, count: 1, truncated: false },
      githubMetadata: 'unavailable',
      parserLanguages: ['ts'],
      limitations: ['One release only'],
    },
    draft: false,
    versions: [{ label: 'v1', href: 'index.html' }],
    claims,
    evidence: [
      {
        id: 'ev_abcdef',
        kind: 'source',
        visibility: 'internal',
        path: 'src/private.ts',
        lineStart: 5,
        lineEnd: 9,
        excerpt: 'const internalValue = 42;',
      },
    ],
    sections: [
      {
        id: 'sec_abcdef',
        snapshotId,
        stableKey: 'Inventory',
        audience,
        title: 'Stock entry',
        claimIds,
        dependencyIds: [],
        publicationState: 'verified',
        blocks: [
          ...claims.map((c) => ({ kind: 'paragraph' as const, claimIds: [c.id], text: c.statement })),
          { kind: 'code', language: 'ts', evidenceId: 'ev_abcdef' },
          { kind: 'steps', journeyId, stepIds: ['save', 'missing'] },
          { kind: 'asset', assetId, alt: 'Save button', caption: 'Entry screen' },
          { kind: 'graph', nodeIds: nodes.map((n) => n.id), edgeIds: edges.map((e) => e.id) },
        ],
      },
      {
        id: 'sec_ghijkl',
        snapshotId,
        stableKey: 'Orders',
        audience,
        title: 'Order history',
        claimIds: [],
        dependencyIds: [],
        publicationState: 'draft',
        blocks: [],
      },
      {
        id: 'sec_ijklmn',
        snapshotId,
        stableKey: 'Unused',
        audience,
        title: 'Withheld section',
        claimIds: [],
        dependencyIds: [],
        publicationState: 'withheld',
        blocks: [],
      },
    ],
    assets: [
      {
        id: assetId,
        sourceFile,
        outputName: 'assets/entry.png',
        mediaType: 'image/png',
        width: 1,
        height: 1,
        alt: 'Save button',
        caption: 'Entry screen',
        label: 'observed_ui',
        capture: {
          id: assetId,
          journeyRunId: 'jrun_abcdef',
          stepId: 'save',
          snapshotId,
          rawHash: sha256(png),
          annotatedHash: sha256(png),
          rawPath: 'raw/sample.png',
          annotatedPath: 'sample.png',
          viewport: { width: 1, height: 1, deviceScaleFactor: 1 },
          urlPath: '/',
          locale: 'en-US',
          role: 'staff',
          browserVersion: 'test',
          fixtureHash: sha256('sample'),
          capturedAt: generatedAt,
          capturePhase: 'before',
          boxes: [],
          maskApplied: false,
          status: 'observed',
        },
      },
    ],
    journeys: [
      {
        id: journeyId,
        snapshotId,
        locale: 'en-US',
        role: 'staff',
        title: 'Entry',
        stableKey: 'entry',
        fixtureId: 'sample',
        baseUrlId: 'local',
        routes: {},
        mutation: 'none',
        fixtureValues: {},
        targets: [
          {
            id: 'submit',
            uiElementId: null,
            description: 'Submit',
            locator: { by: 'role', role: 'button', name: 'Submit', exact: true },
          },
        ],
        steps: ['save', 'missing'].map((id) => ({
          id,
          action: { kind: 'click', targetId: 'submit' },
          assertAfter: [{ kind: 'visible', targetId: 'submit' }],
          capture: 'before',
          highlightIds: [],
          evidenceIds,
          instructionDraft: id === 'save' ? 'Click Submit.' : 'Wrong step',
        })),
      },
    ],
    journeyRuns: [
      {
        id: 'jrun_abcdef',
        journeyId,
        snapshotId,
        grantId: 'appr_abcdef',
        status: 'passed',
        startedAt: generatedAt,
        finishedAt: generatedAt,
        browserVersion: 'test',
        providerCalls: 0,
        steps: [
          {
            stepId: 'save',
            status: 'passed',
            observedLabel: 'Save changes',
            assertions: [{ kind: 'visible', passed: true, detail: 'Submit visible' }],
            error: null,
            assetIds: [assetId],
          },
        ],
      },
    ],
    graph: { nodes, edges },
  };
}

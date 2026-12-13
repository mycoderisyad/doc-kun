import { mkdir, rename, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import type { Browser, Locator, Page } from 'playwright';
import {
  CaptureAsset,
  DocKunError,
  defaultViewport,
  JourneyRun,
  SnapshotId,
  canonicalHash,
  sha256,
  stableId,
  toRepoPath,
  type BoxGeometry,
  type ExecutionGrant,
  type Journey,
  type LocatorSpec,
  type StepResult,
} from '@doc-kun/contracts';
import { annotateWithBrowser, type AnnotationStyle } from './annotate.js';
import { launchChromium } from './browser.js';
import { validateGrant, validateJourney } from './validate.js';

export interface RunJourneyInput {
  journey: Journey;
  grant: ExecutionGrant;
  snapshotId: string;
  expectedRevision?: string;
  assetDir: string;
  viewport?: { width: number; height: number };
  signal?: AbortSignal;
  annotationStyle?: AnnotationStyle;
  accent?: string;
}

export interface RunJourneyResult {
  run: JourneyRun;
  assets: CaptureAsset[];
  blockedRequests: number;
  limitations: string[];
}

function dedupe(items: ReadonlyArray<string>): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of items) {
    if (!seen.has(item)) {
      seen.add(item);
      out.push(item);
    }
  }
  return out;
}

function sanitizeError(err: unknown): string {
  const msg = err instanceof Error ? err.message : String(err);
  return msg.slice(0, 1000);
}

function normalizeText(value: string): string {
  return value.trim().replace(/\s+/g, ' ');
}

function isAllowedHttpOrigin(urlStr: string, allowedOrigin: string): boolean {
  try {
    const parsed = new URL(urlStr);
    return (parsed.protocol === 'http:' || parsed.protocol === 'https:') && parsed.origin === allowedOrigin;
  } catch {
    return false;
  }
}

function isAllowedWsOrigin(wsUrlStr: string, allowedBase: URL): boolean {
  try {
    const parsed = new URL(wsUrlStr);
    const expectedProtocol = allowedBase.protocol === 'https:' ? 'wss:' : 'ws:';
    return parsed.protocol === expectedProtocol && parsed.host === allowedBase.host;
  } catch {
    return false;
  }
}

function assertUrlAllowed(urlStr: string, allowedOrigin: string, allowedPaths: ReadonlySet<string>): void {
  let parsed: URL;
  try {
    parsed = new URL(urlStr);
  } catch {
    throw new Error(`Invalid page URL: ${urlStr}`);
  }
  if (parsed.origin !== allowedOrigin) {
    throw new Error(`Navigated outside allowed origin: ${urlStr}`);
  }
  if (!allowedPaths.has(parsed.pathname)) {
    throw new Error(`Navigated outside allowed routes: ${parsed.pathname}`);
  }
}

async function assertVisibleActionable(
  loc: Locator,
  timeoutMs: number,
): Promise<{ passed: boolean; detail: string }> {
  const visible = await loc.isVisible();
  if (!visible) {
    return { passed: false, detail: 'element is not visible' };
  }
  await loc.scrollIntoViewIfNeeded({ timeout: timeoutMs });
  const box = await loc.boundingBox();
  if (!box || box.width <= 0 || box.height <= 0) {
    return { passed: false, detail: 'element has empty or missing bounding box' };
  }
  const centerX = box.x + box.width / 2;
  const centerY = box.y + box.height / 2;
  const hitOk = await loc.evaluate(
    (el, pt) => {
      interface DomElementLike {
        ownerDocument: {
          elementFromPoint(x: number, y: number): unknown;
          defaultView: { getComputedStyle(target: unknown): { visibility: string; opacity: string } } | null;
        };
        getRootNode(): { elementFromPoint?: (x: number, y: number) => unknown };
        contains(other: unknown): boolean;
      }
      const domEl = el as unknown as DomElementLike;
      const style = domEl.ownerDocument.defaultView?.getComputedStyle(el);
      if (style && (style.visibility === 'hidden' || Number.parseFloat(style.opacity) <= 0)) {
        return false;
      }
      const root = domEl.getRootNode();
      const hit =
        typeof root.elementFromPoint === 'function'
          ? root.elementFromPoint(pt.x, pt.y)
          : domEl.ownerDocument.elementFromPoint(pt.x, pt.y);
      return hit !== null && (hit === el || domEl.contains(hit));
    },
    { x: centerX, y: centerY },
  );
  if (!hitOk) {
    return { passed: false, detail: 'element is obscured or non-interactive at center point' };
  }
  try {
    await loc.click({ trial: true, timeout: Math.min(timeoutMs, 1_500) });
  } catch (err) {
    return { passed: false, detail: `element failed actionability check: ${sanitizeError(err)}` };
  }
  return { passed: true, detail: 'element is visible and actionable' };
}

function escapeAttrValue(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
}

function buildLocator(page: Page, spec: LocatorSpec): Locator {
  switch (spec.by) {
    case 'testId':
      return page.getByTestId(spec.value);
    case 'role':
      return page.getByRole(spec.role as Parameters<Page['getByRole']>[0], {
        name: spec.name,
        exact: spec.exact,
      });
    case 'label':
      return page.getByLabel(spec.value, { exact: spec.exact });
    case 'text':
      return page.getByText(spec.value, { exact: spec.exact });
  }
}

/**
 * Waits, within the step's time budget (at most 10 s), for the target to render, then requires exactly
 * one match. Pages that fetch data render their controls after load, so an immediate count would miss them.
 */
async function resolveStrictLocator(page: Page, spec: LocatorSpec, timeoutMs = 5_000): Promise<Locator> {
  const loc = buildLocator(page, spec);
  try {
    await loc.first().waitFor({ state: 'attached', timeout: Math.min(timeoutMs, 10_000) });
  } catch {
    // The count below reports the miss.
  }
  const count = await loc.count();
  if (count !== 1) {
    throw new Error(`Strict locator (${spec.by}) expected 1 match, found ${count}`);
  }
  return loc;
}

async function readObservedLabel(page: Page, loc: Locator): Promise<string | null> {
  const ariaLabel = await loc.getAttribute('aria-label');
  if (ariaLabel !== null && ariaLabel.trim().length > 0) {
    return ariaLabel.trim().replace(/\s+/g, ' ');
  }

  const id = await loc.getAttribute('id');
  if (id !== null && id.length > 0) {
    const labelLoc = page.locator(`label[for="${escapeAttrValue(id)}"]`);
    if ((await labelLoc.count()) === 1) {
      const labelText = (await labelLoc.innerText()).trim().replace(/\s+/g, ' ');
      if (labelText.length > 0) return labelText;
    }
  }

  const tagName = await loc.evaluate((el) => el.tagName.toLowerCase());
  if (tagName !== 'select' && tagName !== 'input' && tagName !== 'textarea') {
    const text = (await loc.innerText()).trim().replace(/\s+/g, ' ');
    if (text.length > 0) return text;
  }

  for (const attr of ['title', 'placeholder', 'value']) {
    const val = await loc.getAttribute(attr);
    if (val !== null && val.trim().length > 0) {
      return val.trim().replace(/\s+/g, ' ');
    }
  }

  return null;
}

async function atomicWriteFile(filePath: string, data: Buffer): Promise<void> {
  await mkdir(dirname(filePath), { recursive: true });
  const tmpPath = `${filePath}.tmp-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  await writeFile(tmpPath, data);
  await rename(tmpPath, filePath);
}

async function waitForPageReady(page: Page, timeout: number): Promise<void> {
  await page.waitForLoadState('load', { timeout });
  await page.evaluate('document.fonts ? document.fonts.ready : Promise.resolve()');
}

interface CaptureContext {
  browser: Browser;
  page: Page;
  journeyRunId: string;
  snapshotId: string;
  journey: Journey;
  viewport: { width: number; height: number };
  browserVersion: string;
  fixtureHash: string;
  assetDir: string;
  annotationStyle: AnnotationStyle;
  accent: string | undefined;
  targetSpecs: Map<string, LocatorSpec>;
  sensitiveTargetIds: Set<string>;
  allowedOrigin: string;
  allowedPaths: Set<string>;
}

async function collectRequiredMasks(ctx: CaptureContext): Promise<Locator[]> {
  const maskLocators: Locator[] = [];

  const pwInputs = ctx.page.locator('input[type="password" i]');
  const pwCount = await pwInputs.count();
  for (let i = 0; i < pwCount; i++) {
    const item = pwInputs.nth(i);
    if (await item.isVisible()) {
      const box = await item.boundingBox();
      if (!box || box.width <= 0 || box.height <= 0) {
        throw new Error('Required mask could not be applied to visible password input');
      }
      const intersectsViewport =
        box.x + box.width > 0 &&
        box.x < ctx.viewport.width &&
        box.y + box.height > 0 &&
        box.y < ctx.viewport.height;
      if (intersectsViewport) {
        maskLocators.push(item);
      }
    }
  }

  for (const targetId of ctx.sensitiveTargetIds) {
    const spec = ctx.targetSpecs.get(targetId);
    if (!spec) {
      throw new Error(`Required mask target "${targetId}" is missing from journey targets`);
    }
    const loc = buildLocator(ctx.page, spec);
    const count = await loc.count();
    if (count > 1) {
      throw new Error(`Required mask for sensitive target "${targetId}" is ambiguous (${count} matches)`);
    }
    if (count === 1 && (await loc.isVisible())) {
      const box = await loc.boundingBox();
      if (!box || box.width <= 0 || box.height <= 0) {
        throw new Error(`Required mask could not be applied to sensitive target "${targetId}"`);
      }
      const intersectsViewport =
        box.x + box.width > 0 &&
        box.x < ctx.viewport.width &&
        box.y + box.height > 0 &&
        box.y < ctx.viewport.height;
      if (intersectsViewport) {
        maskLocators.push(loc);
      }
    }
  }

  return maskLocators;
}

async function captureAndStore(
  ctx: CaptureContext,
  stepId: string,
  phase: 'before' | 'after',
  targetIds: ReadonlyArray<string>,
  markerNumber: number,
  remainingTimeout: number,
): Promise<CaptureAsset> {
  assertUrlAllowed(ctx.page.url(), ctx.allowedOrigin, ctx.allowedPaths);

  const measuredBoxes: BoxGeometry[] = [];
  const locators: Array<{ targetId: string; loc: Locator; box: { x: number; y: number; width: number; height: number } }> = [];

  for (const targetId of targetIds) {
    const spec = ctx.targetSpecs.get(targetId);
    if (!spec) {
      throw new Error(`Missing target spec for "${targetId}"`);
    }
    const loc = await resolveStrictLocator(ctx.page, spec);
    await loc.scrollIntoViewIfNeeded({ timeout: remainingTimeout });
    await loc.waitFor({ state: 'visible', timeout: remainingTimeout });
    const box = await loc.boundingBox();
    if (!box || box.width <= 0 || box.height <= 0) {
      throw new Error(`Target "${targetId}" has empty or missing bounding box`);
    }
    if (
      box.x < 0 ||
      box.y < 0 ||
      box.x + box.width > ctx.viewport.width ||
      box.y + box.height > ctx.viewport.height
    ) {
      throw new Error(`Target "${targetId}" bounding box lies outside viewport`);
    }
    locators.push({ targetId, loc, box });
    measuredBoxes.push({
      elementId: targetId,
      x: box.x,
      y: box.y,
      width: box.width,
      height: box.height,
      number: markerNumber,
    });
  }

  const maskLocators = await collectRequiredMasks(ctx);
  const maskApplied = maskLocators.length > 0;

  const rawPng = await ctx.page.screenshot({
    animations: 'disabled',
    caret: 'hide',
    scale: 'css',
    fullPage: false,
    ...(maskApplied ? { mask: maskLocators, maskColor: '#0f172a' } : {}),
    timeout: remainingTimeout,
  });

  // Verify DOM layout did not shift > 1px between measurement and screenshot capture.
  for (const entry of locators) {
    const afterBox = await entry.loc.boundingBox();
    if (!afterBox) {
      throw new Error(`Target "${entry.targetId}" disappeared during screenshot capture`);
    }
    const dx = Math.abs(afterBox.x - entry.box.x);
    const dy = Math.abs(afterBox.y - entry.box.y);
    const dw = Math.abs(afterBox.width - entry.box.width);
    const dh = Math.abs(afterBox.height - entry.box.height);
    if (dx > 1 || dy > 1 || dw > 1 || dh > 1) {
      throw new Error(`Layout shifted (>1px) for "${entry.targetId}" during screenshot capture`);
    }
  }

  const annotatedPng = await annotateWithBrowser(ctx.browser, rawPng, measuredBoxes, {
    style: ctx.annotationStyle,
    ...(ctx.accent === undefined ? {} : { accent: ctx.accent }),
    imageWidth: ctx.viewport.width,
    imageHeight: ctx.viewport.height,
    viewportWidth: ctx.viewport.width,
  });

  const rawHash = sha256(rawPng);
  const annotatedHash = sha256(annotatedPng);
  const rawRelPath = toRepoPath(`raw/${rawHash.slice(0, 2)}/${rawHash}.png`);
  const annotatedRelPath = toRepoPath(`annotated/${annotatedHash.slice(0, 2)}/${annotatedHash}.png`);

  await atomicWriteFile(join(ctx.assetDir, ...rawRelPath.split('/')), rawPng);
  await atomicWriteFile(join(ctx.assetDir, ...annotatedRelPath.split('/')), annotatedPng);

  const urlPath = new URL(ctx.page.url()).pathname;
  const capturedAt = new Date().toISOString();
  const assetId = stableId('asset', {
    journeyRunId: ctx.journeyRunId,
    stepId,
    phase,
    rawHash,
    annotatedHash,
  });

  return CaptureAsset.parse({
    id: assetId,
    journeyRunId: ctx.journeyRunId,
    stepId,
    snapshotId: ctx.snapshotId,
    rawHash,
    annotatedHash,
    rawPath: rawRelPath,
    annotatedPath: annotatedRelPath,
    viewport: {
      width: ctx.viewport.width,
      height: ctx.viewport.height,
      deviceScaleFactor: 1,
    },
    urlPath,
    locale: ctx.journey.locale,
    role: ctx.journey.role,
    browserVersion: ctx.browserVersion,
    fixtureHash: ctx.fixtureHash,
    capturedAt,
    capturePhase: phase,
    boxes: measuredBoxes,
    maskApplied,
    status: 'observed',
  });
}

/**
 * Executes a validated declarative Journey inside an isolated Playwright Chromium context
 * bound to an ExecutionGrant. Never invokes any AI/provider code (`providerCalls: 0`).
 */
export async function runJourney(input: RunJourneyInput): Promise<RunJourneyResult> {
  const snapshotId = SnapshotId.parse(input.snapshotId);
  const journeyValidation = validateJourney(input.journey);
  if (!journeyValidation.valid) {
    throw new DocKunError('invalid_input', 'Journey validation failed', {
      details: { issues: journeyValidation.issues },
    });
  }

  const grantValidation = validateGrant(input.grant, input.journey);
  if (!grantValidation.valid) {
    const firstCode = grantValidation.issues[0]?.code;
    const errorCode =
      firstCode === 'grant_expired' || firstCode === 'mutation_not_permitted' || firstCode === 'route_not_allowed'
        ? 'approval_required'
        : 'invalid_input';
    throw new DocKunError(errorCode, 'Execution grant validation failed', {
      details: { issues: grantValidation.issues },
    });
  }

  const journey = input.journey;
  const grant = input.grant;
  const viewport = input.viewport ?? { ...defaultViewport };
  const startedAtMs = Date.now();
  const startedAt = new Date(startedAtMs).toISOString();
  const journeyRunId = stableId('jrun', {
    journeyId: journey.id,
    snapshotId,
    grantId: grant.id,
    startedAt,
  });

  if (input.signal?.aborted) {
    const finishedAt = new Date().toISOString();
    const run = JourneyRun.parse({
      id: journeyRunId,
      journeyId: journey.id,
      snapshotId,
      grantId: grant.id,
      status: 'aborted',
      startedAt,
      finishedAt,
      browserVersion: 'not-launched',
      steps: journey.steps.map((s) => ({
        stepId: s.id,
        status: 'skipped',
        observedLabel: null,
        assertions: [],
        error: null,
        assetIds: [],
      })),
      providerCalls: 0,
    });
    return { run, assets: [], blockedRequests: 0, limitations: [] };
  }

  const targetSpecs = new Map<string, LocatorSpec>();
  for (const target of journey.targets) {
    targetSpecs.set(target.id, target.locator);
  }

  const sensitiveValueIds = new Set(journey.sensitiveFixtureValueIds ?? []);
  const sensitiveTargetIds = new Set<string>();

  const fixtureHash = canonicalHash({
    fixtureId: journey.fixtureId,
    fixtureValues: journey.fixtureValues,
  });

  const allowedBaseUrl = new URL(grant.baseUrl);
  const allowedOrigin = allowedBaseUrl.origin;
  const allowedPaths = new Set<string>();
  for (const routeId of grant.allowedRouteIds) {
    const mappedPath = grant.allowedRoutes[routeId];
    if (mappedPath !== undefined) {
      allowedPaths.add(new URL(mappedPath, grant.baseUrl).pathname);
    }
  }

  const expiresAtMs = Date.parse(grant.expiresAt);
  const deadline = Math.min(expiresAtMs, startedAtMs + grant.timeoutMs);
  const remainingTimeout = (): number => Math.max(1, deadline - Date.now());

  const browser = await launchChromium();
  const browserVersion = `chromium ${browser.version()}`;
  const runAbortController = new AbortController();
  let blockedRequests = 0;
  const blockedReasons: string[] = [];
  const limitations: string[] = [];
  const assets: CaptureAsset[] = [];
  const stepResults: StepResult[] = [];
  let failed = false;
  let aborted = false;
  let deadlineExceeded = false;
  let revisionVerified = false;
  let disallowedNavigationError: string | null = null;
  let hasNavigated = false;

  const onAbortOrTimeout = (isTimeout: boolean): void => {
    if (isTimeout) {
      deadlineExceeded = true;
    }
    runAbortController.abort();
    void browser.close().catch(() => undefined);
  };

  const deadlineTimer = setTimeout(() => {
    onAbortOrTimeout(true);
  }, Math.max(0, deadline - Date.now()));
  const onSignalAbort = (): void => {
    onAbortOrTimeout(false);
  };
  input.signal?.addEventListener('abort', onSignalAbort, { once: true });

  try {
    const context = await browser.newContext({
      viewport,
      deviceScaleFactor: 1,
      locale: journey.locale,
      reducedMotion: 'reduce',
      colorScheme: 'light',
      acceptDownloads: false,
      serviceWorkers: 'block',
    });

    await context.route('**/*', async (route) => {
      const reqUrl = route.request().url();
      if (!isAllowedHttpOrigin(reqUrl, allowedOrigin)) {
        blockedRequests++;
        blockedReasons.push(`Blocked non-allowed origin request: ${new URL(reqUrl).origin}`);
        await route.abort('blockedbyclient').catch(() => undefined);
        return;
      }

      try {
        const response = await route.fetch({
          maxRedirects: 0,
          timeout: remainingTimeout(),
          signal: runAbortController.signal,
        });
        const status = response.status();
        if (status >= 300 && status < 400) {
          const location = response
            .headersArray()
            .find((h) => h.name.toLowerCase() === 'location')?.value;
          if (location !== undefined) {
            let redirectTarget: URL | null = null;
            try {
              redirectTarget = new URL(location, reqUrl);
            } catch {
              redirectTarget = null;
            }
            if (
              !redirectTarget ||
              (redirectTarget.protocol !== 'http:' && redirectTarget.protocol !== 'https:') ||
              redirectTarget.origin !== allowedOrigin
            ) {
              blockedRequests++;
              blockedReasons.push(`Blocked off-origin redirect from ${allowedOrigin} to ${redirectTarget?.origin ?? 'invalid destination'}`);
              await response.dispose().catch(() => undefined);
              await route.abort('blockedbyclient').catch(() => undefined);
              return;
            }
          }
        }
        await route.fulfill({ response });
      } catch {
        await route.abort('aborted').catch(() => undefined);
      }
    });

    await context.routeWebSocket(
      () => true,
      (wsRoute) => {
        const wsUrl = wsRoute.url();
        if (!isAllowedWsOrigin(wsUrl, allowedBaseUrl)) {
          blockedRequests++;
          blockedReasons.push(`Blocked non-allowed origin WebSocket: ${new URL(wsUrl).origin}`);
          void wsRoute.close({ code: 1008, reason: 'Blocked cross-origin WebSocket' }).catch(() => undefined);
          return;
        }
        wsRoute.connectToServer();
      },
    );

    const page = await context.newPage();
    page.on('framenavigated', (frame) => {
      if (frame !== page.mainFrame()) return;
      const urlStr = frame.url();
      if (!hasNavigated && urlStr === 'about:blank') return;
      try {
        assertUrlAllowed(urlStr, allowedOrigin, allowedPaths);
      } catch (err) {
        disallowedNavigationError = sanitizeError(err);
      }
    });
    context.on('page', (popup) => {
      if (popup !== page) {
        blockedRequests++;
        blockedReasons.push('Blocked popup window');
        void popup.close().catch(() => undefined);
      }
    });
    page.on('popup', (popup) => {
      blockedRequests++;
      blockedReasons.push('Blocked popup window');
      void popup.close().catch(() => undefined);
    });

    const captureCtx: CaptureContext = {
      browser,
      page,
      journeyRunId,
      snapshotId,
      journey,
      viewport,
      browserVersion,
      fixtureHash,
      assetDir: input.assetDir,
      annotationStyle: input.annotationStyle ?? 'combined',
      accent: input.accent,
      targetSpecs,
      sensitiveTargetIds,
      allowedOrigin,
      allowedPaths,
    };

    for (let stepIdx = 0; stepIdx < journey.steps.length; stepIdx++) {
      const step = journey.steps[stepIdx]!;
      if (failed || aborted) {
        stepResults.push({
          stepId: step.id,
          status: 'skipped',
          observedLabel: null,
          assertions: [],
          error: null,
          assetIds: [],
        });
        continue;
      }

      if (input.signal?.aborted || deadlineExceeded || Date.now() >= deadline) {
        aborted = true;
        stepResults.push({
          stepId: step.id,
          status: 'skipped',
          observedLabel: null,
          assertions: [],
          error: input.signal?.aborted ? 'Run aborted' : 'Execution grant timeout exceeded',
          assetIds: [],
        });
        continue;
      }

      const stepAssets: CaptureAsset[] = [];
      const stepAssetIds: string[] = [];
      const assertions: StepResult['assertions'] = [];
      let observedLabel: string | null = null;

      try {
        const action = step.action;
        if (action.kind !== 'navigate') {
          const spec = targetSpecs.get(action.targetId);
          if (!spec) throw new Error(`Unknown target "${action.targetId}"`);
          const loc = await resolveStrictLocator(page, spec, remainingTimeout());
          await loc.waitFor({ state: 'visible', timeout: remainingTimeout() });
          observedLabel = await readObservedLabel(page, loc);
        }

        if (step.capture === 'before' || step.capture === 'both') {
          const beforeTargets = dedupe([
            ...(action.kind === 'navigate' ? [] : [action.targetId]),
            ...step.highlightIds,
          ]);
          const asset = await captureAndStore(
            captureCtx,
            step.id,
            'before',
            beforeTargets,
            stepIdx + 1,
            remainingTimeout(),
          );
          stepAssets.push(asset);
          stepAssetIds.push(asset.id);
        }

        // Execute fixed allowlisted action
        if (action.kind === 'navigate') {
          const routePath = grant.allowedRoutes[action.routeId];
          if (routePath === undefined || journey.routes[action.routeId] !== routePath) {
            throw new Error(`Route "${action.routeId}" is not approved by execution grant`);
          }
          const targetUrl = new URL(routePath, grant.baseUrl).toString();
          if (new URL(targetUrl).origin !== allowedOrigin) {
            throw new Error(`Navigation origin mismatch for route "${action.routeId}"`);
          }
          hasNavigated = true;
          await page.goto(targetUrl, { waitUntil: 'load', timeout: remainingTimeout() });
          await waitForPageReady(page, remainingTimeout());

          if (disallowedNavigationError !== null) {
            throw new Error(disallowedNavigationError);
          }
          assertUrlAllowed(page.url(), allowedOrigin, allowedPaths);

          if (!revisionVerified) {
            const meta = page.locator('meta[name="doc-kun-revision"]');
            const metaCount = await meta.count();
            const observedRev = metaCount === 1 ? await meta.getAttribute('content') : null;
            if (input.expectedRevision !== undefined) {
              if (metaCount !== 1 || observedRev !== input.expectedRevision) {
                throw new Error(
                  `Runtime revision mismatch: expected "${input.expectedRevision}", observed "${observedRev ?? 'missing'}"`,
                );
              }
            } else {
              limitations.push(
                observedRev
                  ? `runtime version unverified (expectedRevision omitted; observed ${observedRev})`
                  : 'runtime version unverified (expectedRevision omitted; meta tag missing)',
              );
            }
            revisionVerified = true;
          }
        } else if (action.kind === 'click') {
          const spec = targetSpecs.get(action.targetId)!;
          const loc = await resolveStrictLocator(page, spec, remainingTimeout());
          await loc.scrollIntoViewIfNeeded({ timeout: remainingTimeout() });
          await loc.click({ timeout: remainingTimeout() });
          await page.waitForLoadState('load', { timeout: remainingTimeout() });
        } else if (action.kind === 'fill') {
          const spec = targetSpecs.get(action.targetId)!;
          const value = journey.fixtureValues[action.fixtureValueId];
          if (value === undefined) {
            throw new Error(`Missing fixture value "${action.fixtureValueId}"`);
          }
          const loc = await resolveStrictLocator(page, spec, remainingTimeout());
          await loc.scrollIntoViewIfNeeded({ timeout: remainingTimeout() });
          await loc.fill(value, { timeout: remainingTimeout() });
          if (sensitiveValueIds.has(action.fixtureValueId)) {
            sensitiveTargetIds.add(action.targetId);
          }
          const actualValue = await loc.inputValue({ timeout: remainingTimeout() });
          const passed = actualValue === value;
          const isSensitive = sensitiveValueIds.has(action.fixtureValueId);
          assertions.push({
            kind: 'value',
            passed,
            detail: isSensitive
              ? passed
                ? `${action.targetId} value matches sensitive fixture "${action.fixtureValueId}"`
                : `${action.targetId} value did not match sensitive fixture "${action.fixtureValueId}"`
              : passed
                ? `${action.targetId} value is "${actualValue}"`
                : `${action.targetId} expected value "${value}", got "${actualValue}"`,
          });
          if (!passed) {
            throw new Error(
              isSensitive
                ? `Postcondition failed: target "${action.targetId}" value did not match sensitive fixture "${action.fixtureValueId}"`
                : `Postcondition failed: target "${action.targetId}" expected value "${value}", got "${actualValue}"`,
            );
          }
        } else if (action.kind === 'select') {
          const spec = targetSpecs.get(action.targetId)!;
          const value = journey.fixtureValues[action.fixtureValueId];
          if (value === undefined) {
            throw new Error(`Missing fixture value "${action.fixtureValueId}"`);
          }
          const loc = await resolveStrictLocator(page, spec, remainingTimeout());
          await loc.scrollIntoViewIfNeeded({ timeout: remainingTimeout() });
          await loc.selectOption(value, { timeout: remainingTimeout() });
          if (sensitiveValueIds.has(action.fixtureValueId)) {
            sensitiveTargetIds.add(action.targetId);
          }
          const selected = await loc.evaluate((el) => {
            interface SelectElementLike {
              tagName: string;
              value: string;
              selectedOptions?: { [index: number]: { textContent: string | null } | undefined };
            }
            const sel = el as unknown as SelectElementLike;
            if (sel.tagName.toLowerCase() === 'select') {
              const opt = sel.selectedOptions?.[0];
              return { value: sel.value, label: (opt?.textContent ?? '').trim() };
            }
            return null;
          });
          const actualValue = selected ? selected.value : await loc.inputValue({ timeout: remainingTimeout() });
          const passed = actualValue === value || (selected !== null && selected.label === value);
          const isSensitive = sensitiveValueIds.has(action.fixtureValueId);
          assertions.push({
            kind: 'value',
            passed,
            detail: isSensitive
              ? passed
                ? `${action.targetId} selection matches sensitive fixture "${action.fixtureValueId}"`
                : `${action.targetId} selection did not match sensitive fixture "${action.fixtureValueId}"`
              : passed
                ? `${action.targetId} selected "${actualValue}"`
                : `${action.targetId} expected selection "${value}", got "${actualValue}"`,
          });
          if (!passed) {
            throw new Error(
              isSensitive
                ? `Postcondition failed: target "${action.targetId}" selection did not match sensitive fixture "${action.fixtureValueId}"`
                : `Postcondition failed: target "${action.targetId}" expected selection "${value}", got "${actualValue}"`,
            );
          }
        }

        if (disallowedNavigationError !== null) {
          throw new Error(disallowedNavigationError);
        }
        assertUrlAllowed(page.url(), allowedOrigin, allowedPaths);

        if (blockedRequests > 0) {
          throw new Error(blockedReasons[0] ?? 'Blocked unauthorized network egress');
        }

        // Evaluate assertions
        for (const assertion of step.assertAfter) {
          if (input.signal?.aborted || deadlineExceeded || Date.now() >= deadline) {
            throw new Error(input.signal?.aborted ? 'Run aborted during assertion' : 'Execution grant timeout exceeded');
          }
          if (assertion.kind === 'visible') {
            const spec = targetSpecs.get(assertion.targetId);
            if (!spec) throw new Error(`Unknown assertion target "${assertion.targetId}"`);
            const loc = await resolveStrictLocator(page, spec, remainingTimeout());
            const visResult = await assertVisibleActionable(loc, remainingTimeout());
            assertions.push({
              kind: 'visible',
              passed: visResult.passed,
              detail: `${assertion.targetId}: ${visResult.detail}`,
            });
            if (!visResult.passed) {
              throw new Error(`Assertion failed: target "${assertion.targetId}" (${visResult.detail})`);
            }
          } else if (assertion.kind === 'text') {
            const spec = targetSpecs.get(assertion.targetId);
            if (!spec) throw new Error(`Unknown assertion target "${assertion.targetId}"`);
            const loc = await resolveStrictLocator(page, spec, remainingTimeout());
            const actual = normalizeText(await loc.innerText());
            const expected = normalizeText(assertion.expected);
            const passed = actual === expected;
            assertions.push({
              kind: 'text',
              passed,
              detail: passed
                ? `${assertion.targetId} matches expected text`
                : `${assertion.targetId} text "${actual}" did not match "${expected}"`,
            });
            if (!passed) {
              throw new Error(
                `Assertion failed: target "${assertion.targetId}" expected "${expected}", got "${actual}"`,
              );
            }
          } else if (assertion.kind === 'url') {
            const expectedRawPath = grant.allowedRoutes[assertion.routeId];
            if (expectedRawPath === undefined || journey.routes[assertion.routeId] !== expectedRawPath) {
              throw new Error(`Unknown or unapproved assertion routeId "${assertion.routeId}"`);
            }
            const expectedPath = new URL(expectedRawPath, grant.baseUrl).pathname;
            const actualPath = new URL(page.url()).pathname;
            const passed = actualPath === expectedPath;
            assertions.push({
              kind: 'url',
              passed,
              detail: passed
                ? `URL path is "${actualPath}"`
                : `Expected URL path "${expectedPath}", got "${actualPath}"`,
            });
            if (!passed) {
              throw new Error(`Assertion failed: expected URL "${expectedPath}", got "${actualPath}"`);
            }
          }
        }

        if (disallowedNavigationError !== null) {
          throw new Error(disallowedNavigationError);
        }
        assertUrlAllowed(page.url(), allowedOrigin, allowedPaths);

        if (blockedRequests > 0) {
          throw new Error(blockedReasons[0] ?? 'Blocked unauthorized network egress');
        }

        if (step.capture === 'after' || step.capture === 'both') {
          const afterTargets =
            step.highlightIds.length > 0
              ? dedupe(step.highlightIds)
              : dedupe(
                  step.assertAfter
                    .filter((a): a is Extract<typeof a, { targetId: string }> => 'targetId' in a)
                    .map((a) => a.targetId),
                );
          const asset = await captureAndStore(
            captureCtx,
            step.id,
            'after',
            afterTargets,
            stepIdx + 1,
            remainingTimeout(),
          );
          stepAssets.push(asset);
          stepAssetIds.push(asset.id);
        }

        if (blockedRequests > 0) {
          throw new Error(blockedReasons[0] ?? 'Blocked unauthorized network egress');
        }

        assets.push(...stepAssets);
        stepResults.push({
          stepId: step.id,
          status: 'passed',
          observedLabel,
          assertions,
          error: null,
          assetIds: stepAssetIds,
        });
      } catch (err) {
        if (input.signal?.aborted || deadlineExceeded || Date.now() >= deadline) {
          aborted = true;
        } else {
          failed = true;
        }
        // Withhold all assets captured in this failed step and any earlier steps in the failed run.
        for (const a of stepAssets) {
          assets.push(CaptureAsset.parse({ ...a, status: 'withheld' }));
        }
        for (let k = 0; k < assets.length; k++) {
          if (assets[k]!.status !== 'withheld') {
            assets[k] = CaptureAsset.parse({ ...assets[k]!, status: 'withheld' });
          }
        }
        stepResults.push({
          stepId: step.id,
          status: 'failed',
          observedLabel,
          assertions,
          error: sanitizeError(err),
          assetIds: stepAssetIds,
        });
      }
    }

    if (!failed && !aborted && ((input.expectedRevision !== undefined && !revisionVerified) || blockedRequests > 0)) {
      failed = true;
      for (let k = 0; k < assets.length; k++) {
        assets[k] = CaptureAsset.parse({ ...assets[k]!, status: 'withheld' });
      }
    }

    if (blockedReasons.length > 0) {
      limitations.push(...dedupe(blockedReasons));
    }

    const finishedAt = new Date().toISOString();
    const status = aborted ? 'aborted' : failed ? 'failed' : 'passed';
    const run = JourneyRun.parse({
      id: journeyRunId,
      journeyId: journey.id,
      snapshotId,
      grantId: grant.id,
      status,
      startedAt,
      finishedAt,
      browserVersion,
      steps: stepResults,
      providerCalls: 0,
    });

    return { run, assets, blockedRequests, limitations };
  } finally {
    clearTimeout(deadlineTimer);
    input.signal?.removeEventListener('abort', onSignalAbort);
    await browser.close().catch(() => undefined);
  }
}

# `@doc-kun/visual`

Deterministic code-driven UI inventory extraction, journey validation, browser capture, and SVG overlay annotation (`providerCalls: 0`).

## Modules

- `inventory.ts` — `extractUiInventory`: in-memory `ts-morph` AST parser for React / React Router routes, interactive elements, accessible names, labels, handlers, conditional UI, and static-analysis limitations.
- `validate.ts` — `validateJourney`, `validateGrant`: Zod contract checks, strict `LocatorSpec` and action allowlists, target/route/fixture reference checks, mutation consistency, and loopback/expiry grant verification.
- `markers.ts` — `placeMarkers`: deterministic candidate scoring around padded target bounding boxes with stable tie-breaking, canvas clamping, and leader arrow endpoints.
- `annotate.ts` — `annotate`, `buildAnnotationSvg`: deterministic SVG overlay (6px padded high-contrast box with halo, numbered circular badge, arrow) composited over raw PNG without modifying pixels outside the overlay.
- `runner.ts` — `runJourney`: isolated Playwright Chromium runner (viewport from `visual.viewport`, default `1024x640`, `deviceScaleFactor: 1`, `reducedMotion: 'reduce'`, origin-locked route interception, popup/download denial, `doc-kun-revision` check, strict single-match locators, layout-shift rejection, content-addressed raw/annotated PNG storage, `withheld` assets on failure).

## Why Chromium `<canvas>` for SVG compositing

We chose Playwright Chromium `<canvas>` + sandboxed `data:image/svg+xml` compositing over `sharp`:

1. **Zero native build dependencies**: `sharp` requires `libvips` native binaries and platform-specific lockfile entries, whereas Playwright Chromium (`ms-playwright`) is already a required dependency of this package and runs consistently across Windows, macOS, and Linux.
2. **Reuse of the active browser instance**: During `runJourney`, `annotateWithBrowser` reuses the already-launched Chromium process inside a clean isolated context with non-`data:` network requests aborted.
3. **Pixel-exact preservation outside the overlay**: Drawing the raw PNG onto `<canvas>` at 1:1 natural pixel dimensions and compositing the transparent-background SVG `<img>` on top leaves every pixel outside the overlay untouched, while Chromium rasterizes SVG shapes and system-font text deterministically with zero external resources.

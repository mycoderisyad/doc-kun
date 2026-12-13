# @doc-kun/publishing

Pass an approved, evidence-checked `RenderBundle` and a dedicated version directory to the selected functions. Await each call before starting the next one. The caller owns approvals and the single-writer lock. For any bundle with assets, pass the trusted asset directory as `assetRoot` to each renderer. The publisher resolves filesystem links and reads only files inside that directory.

```ts
import { resolve } from 'node:path';
import { renderPdf, renderDocx } from '@doc-kun/publishing';

const assetRoot = resolve(workspace, '.doc-kun', 'assets');
const pdf = await renderPdf(userBundle, versionDir, { assetRoot, timeoutMs: 30_000 });
const docx = await renderDocx(userBundle, versionDir, { assetRoot });
```

Each function returns a `RenderedArtifact` with a root-relative primary path, file list, SHA-256 and warnings. Repeated calls retain other formats for the same snapshot. Use a fresh directory for a separate delivery or snapshot. A mixed audience directory includes developer material and must never be shared as a client package.

| Function         | Layout and behavior                                                                                                                                                                       |
| ---------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `renderMarkdown` | Open `<audience>/markdown/index.md` offline. Multi-section guides link to `sections/*.md`. Long chapters split at block boundaries near 400 lines, preserving code and Mermaid blocks. Keep the whole Markdown directory together. Developer references use supplied HTTPS permalinks when available.                               |
| `renderHtmlSite` | Open `<audience>/site/index.html` directly. Search, graph links, evidence panels and styles run locally. Supply relative HTML version links. Ship referenced sibling versions separately. |
| `renderPdf`      | A4, light only. Cover, contents with printed page numbers, numbered chapters that share a page when they fit, per-chapter source list with each limitation printed once, bookmarks for every heading, embedded images and Geist typefaces, running title and page count. Client manuals set each capture beside its step. Requires Playwright Chromium, which prints the document twice to resolve page numbers. The optional timeout controls browser launch and default page operations. |
| `renderDocx`     | Editable headings, numbered steps, tables, images and captions. Refresh the TOC in Word. Page breaks can differ from PDF.                                                                 |

Manuals are named `user/User-Manual-<locale>.pdf` and `.docx`. Developer documents use `developer/Developer-Guide-<locale>`. Agent bundles support Markdown only. The public manifest hashes the payload files. The ownership marker also hashes the manifest. Neither file hashes itself.

## Publication rules

- Include only current, matching sections. Withhold stale sections and any paragraph with a missing, unverified or rejected claim. Developer output labels inferred paragraphs; the PDF marks them with an asterisk on the source number and explains the mark once on the contents page. User and agent output omit them. User output also omits unverified graph edges. A draft section, dirty snapshot or draft bundle marks the document as a draft.
- Use the latest matching journey run for instructions. A published step or observed image requires a passed run and step with at least one assertion, all passing. Use `{control}` in instruction text for precise observed label substitution. Observed UI requires an observed capture for the same asset, snapshot and locale, linked to the recorded step. A mismatch between the annotated hash and the image bytes blocks the export.
- Version links must be relative HTML paths. Only links matching `../../../<version>/<audience>/site/index.html` may refer to parent directories. They must use the current audience and a version directory of 1–64 ASCII letters, digits, dots, underscores or hyphens.
- Graph links match section stable keys or section IDs, then dependencies. Otherwise the containing chapter is the target. The contract has no explicit node-to-section field.
- Supply branding logos as approved assets whose output name matches `branding.logoPath`. Only static SVG drawing primitives are supported. SVG validation and Word rasterization use offline Chromium. PNG-only Markdown and DOCX do not launch Chromium.
- `scanClientLeakage(pathsOrDirectory, bundle)` accepts filesystem paths or one directory and returns a promise for `{ ok, findings }`. Findings name categories without repeating sensitive data. Renderers check selected content before encoding and scan staged client files before publication. Failures raise `DocKunError` with `verification_failed`. These checks cover known evidence, text patterns, PNG metadata, DOCX parts and the text encoding used by Chromium PDFs. They do not read text from pixels or verify arbitrary third-party PDFs. Review screenshots separately.
- `publishAtomically(stagingDir, finalDir)` requires disjoint paths on one volume. It refuses links, unmanaged nonempty destinations and changes to the managed inventory. Publication renames the staged directory into place. Replacement uses a temporary backup and rollback, so readers may briefly see a missing directory. A process crash between renames can leave a sibling `.doc-kun-backup-*` for recovery.

Run `pnpm exec vitest run packages/publishing` from the workspace root. Tests use explicitly synthetic data, a real PNG and the installed Playwright headless Chromium. DOCX inspection resolves the ZIP reader used by the pinned docx package.

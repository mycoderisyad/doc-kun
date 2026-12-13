import {
  Node,
  Project,
  SyntaxKind,
  ts,
  type JsxAttribute,
  type JsxOpeningElement,
  type JsxSelfClosingElement,
  type SourceFile,
} from 'ts-morph';
import {
  RouteRecord,
  SnapshotId,
  UIElement,
  stableId,
  toRepoPath,
} from '@doc-kun/contracts';

export interface SourceFileInput {
  path: string;
  content: string;
}

export interface EvidenceSpan {
  path: string;
  lineStart: number;
  lineEnd: number;
}

export interface ExtractUiInventoryOptions {
  snapshotId: string;
  evidenceIdFor: (span: EvidenceSpan) => string;
}

export interface UiInventory {
  routes: RouteRecord[];
  elements: UIElement[];
  limitations: string[];
}

type JsxOpenOrSelf = JsxOpeningElement | JsxSelfClosingElement;

const SOURCE_EXTENSIONS = new Set(['.ts', '.tsx', '.js', '.jsx']);
const INTERACTIVE_TAGS = new Set(['button', 'a', 'Link', 'NavLink', 'input', 'select', 'textarea', 'form']);
const CONTAINER_TAGS = new Set([
  'form',
  'table',
  'thead',
  'tbody',
  'tfoot',
  'tr',
  'section',
  'main',
  'header',
  'footer',
  'nav',
  'aside',
  'ul',
  'ol',
  'div',
]);
const ROUTE_PATH_REGEX = /^\/[A-Za-z0-9_\-/:.]*$/;

function hasSourceExtension(filePath: string): boolean {
  const dot = filePath.lastIndexOf('.');
  if (dot < 0) return false;
  return SOURCE_EXTENSIONS.has(filePath.slice(dot).toLowerCase());
}

function dirnamePosix(filePath: string): string {
  const idx = filePath.lastIndexOf('/');
  return idx < 0 ? '' : filePath.slice(0, idx);
}

function joinPosix(baseDir: string, relative: string): string {
  const parts = baseDir === '' ? [] : baseDir.split('/');
  for (const seg of relative.split('/')) {
    if (seg === '' || seg === '.') continue;
    if (seg === '..') {
      if (parts.length > 0) parts.pop();
    } else {
      parts.push(seg);
    }
  }
  return parts.join('/');
}

function resolveModulePath(fromFile: string, specifier: string, knownPaths: Set<string>): string | undefined {
  if (!specifier.startsWith('.')) return undefined;
  const base = joinPosix(dirnamePosix(fromFile), specifier);
  const candidates = [
    base,
    `${base}.tsx`,
    `${base}.ts`,
    `${base}.jsx`,
    `${base}.js`,
    `${base}/index.tsx`,
    `${base}/index.ts`,
    `${base}/index.jsx`,
    `${base}/index.js`,
  ];
  for (const candidate of candidates) {
    if (knownPaths.has(candidate)) return candidate;
  }
  return undefined;
}

interface StaticStringAttr {
  present: boolean;
  value?: string;
  dynamic: boolean;
}

function getJsxAttribute(node: JsxOpenOrSelf, name: string): JsxAttribute | undefined {
  for (const attr of node.getAttributes()) {
    if (Node.isJsxAttribute(attr) && attr.getNameNode().getText() === name) {
      return attr;
    }
  }
  return undefined;
}

function extractStaticStringAttr(node: JsxOpenOrSelf, name: string): StaticStringAttr {
  const attr = getJsxAttribute(node, name);
  if (!attr) return { present: false, dynamic: false };
  const init = attr.getInitializer();
  if (!init) return { present: true, dynamic: false };
  if (Node.isStringLiteral(init)) {
    return { present: true, value: init.getLiteralValue(), dynamic: false };
  }
  if (Node.isJsxExpression(init)) {
    const expr = init.getExpression();
    if (!expr) return { present: true, dynamic: false };
    if (Node.isStringLiteral(expr) || Node.isNoSubstitutionTemplateLiteral(expr)) {
      return { present: true, value: expr.getLiteralValue(), dynamic: false };
    }
    return { present: true, dynamic: true };
  }
  return { present: true, dynamic: true };
}

function extractRouteElementComponent(node: JsxOpenOrSelf): { componentName: string | null; dynamic: boolean } {
  const elementAttr = getJsxAttribute(node, 'element');
  if (elementAttr) {
    const init = elementAttr.getInitializer();
    if (init && Node.isJsxExpression(init)) {
      const expr = init.getExpression();
      if (expr) {
        if (Node.isJsxSelfClosingElement(expr)) {
          return { componentName: expr.getTagNameNode().getText(), dynamic: false };
        }
        if (Node.isJsxElement(expr)) {
          return { componentName: expr.getOpeningElement().getTagNameNode().getText(), dynamic: false };
        }
      }
    }
    return { componentName: null, dynamic: true };
  }

  const componentAttr = getJsxAttribute(node, 'Component');
  if (componentAttr) {
    const init = componentAttr.getInitializer();
    if (init && Node.isJsxExpression(init)) {
      const expr = init.getExpression();
      if (expr && Node.isIdentifier(expr)) {
        return { componentName: expr.getText(), dynamic: false };
      }
    }
    return { componentName: null, dynamic: true };
  }

  return { componentName: null, dynamic: false };
}

interface TextExtractionResult {
  text: string | undefined;
  dynamic: boolean;
}

function collectJsxChildrenText(node: Node): TextExtractionResult {
  if (!Node.isJsxElement(node)) {
    return { text: undefined, dynamic: false };
  }
  const parts: string[] = [];
  let dynamic = false;

  for (const child of node.getJsxChildren()) {
    if (Node.isJsxText(child)) {
      const raw = child.getText();
      if (raw.trim().length > 0) {
        parts.push(raw);
      } else if (raw.length > 0 && parts.length > 0) {
        parts.push(' ');
      }
    } else if (Node.isJsxExpression(child)) {
      const expr = child.getExpression();
      if (!expr) continue;
      if (Node.isStringLiteral(expr) || Node.isNoSubstitutionTemplateLiteral(expr)) {
        parts.push(expr.getLiteralValue());
      } else {
        dynamic = true;
      }
    } else if (Node.isJsxElement(child)) {
      const nested = collectJsxChildrenText(child);
      if (nested.dynamic) {
        dynamic = true;
      } else if (nested.text !== undefined) {
        parts.push(nested.text);
      }
    }
  }

  if (dynamic) {
    return { text: undefined, dynamic: true };
  }
  const collapsed = parts.join('').replace(/\s+/g, ' ').trim();
  return { text: collapsed.length > 0 ? collapsed : undefined, dynamic: false };
}

function findEnclosingComponentName(node: Node): string | undefined {
  let current: Node | undefined = node.getParent();
  while (current) {
    if (Node.isFunctionDeclaration(current)) {
      const name = current.getName();
      if (name && /^[A-Z]/.test(name)) return name;
    } else if (Node.isVariableDeclaration(current)) {
      const name = current.getName();
      const init = current.getInitializer();
      if (/^[A-Z]/.test(name) && init && (Node.isArrowFunction(init) || Node.isFunctionExpression(init))) {
        return name;
      }
    }
    current = current.getParent();
  }
  return undefined;
}

function isConditionallyRendered(node: Node): boolean {
  let current: Node | undefined = node;
  while (current) {
    const parent: Node | undefined = current.getParent();
    if (!parent) break;
    if (Node.isFunctionDeclaration(parent) || Node.isArrowFunction(parent) || Node.isFunctionExpression(parent)) {
      // Stop at enclosing callback/component unless that callback itself is inside a conditional outside?
      // Keep walking only if inside anonymous arrow callback (e.g. .map), stop at named component.
      if (Node.isFunctionDeclaration(parent)) {
        const fnName = parent.getName();
        if (fnName && /^[A-Z]/.test(fnName)) break;
      }
      const grand = parent.getParent();
      if (Node.isVariableDeclaration(grand) && /^[A-Z]/.test(grand.getName())) {
        break;
      }
    }
    if (Node.isConditionalExpression(parent)) {
      if (parent.getWhenTrue() === current || parent.getWhenFalse() === current) {
        return true;
      }
    }
    if (Node.isBinaryExpression(parent)) {
      const op = parent.getOperatorToken().getKind();
      if (
        (op === SyntaxKind.AmpersandAmpersandToken ||
          op === SyntaxKind.BarBarToken ||
          op === SyntaxKind.QuestionQuestionToken) &&
        parent.getRight() === current
      ) {
        return true;
      }
    }
    if (Node.isIfStatement(parent) || Node.isCaseClause(parent) || Node.isDefaultClause(parent)) {
      return true;
    }
    current = parent;
  }
  return false;
}

interface ImportBinding {
  sourcePath: string;
  exportedName: string;
}

function collectImportBindings(sf: SourceFile, filePath: string, knownPaths: Set<string>): Map<string, ImportBinding> {
  const bindings = new Map<string, ImportBinding>();
  for (const decl of sf.getImportDeclarations()) {
    const resolved = resolveModulePath(filePath, decl.getModuleSpecifierValue(), knownPaths);
    if (!resolved) continue;
    const defaultImport = decl.getDefaultImport();
    if (defaultImport) {
      bindings.set(defaultImport.getText(), { sourcePath: resolved, exportedName: 'default' });
    }
    for (const named of decl.getNamedImports()) {
      const localName = named.getAliasNode()?.getText() ?? named.getName();
      bindings.set(localName, { sourcePath: resolved, exportedName: named.getName() });
    }
  }
  return bindings;
}

function collectLocalDeclarations(sf: SourceFile): Set<string> {
  const names = new Set<string>();
  for (const fn of sf.getFunctions()) {
    const n = fn.getName();
    if (n) names.add(n);
  }
  for (const v of sf.getVariableDeclarations()) {
    names.add(v.getName());
  }
  return names;
}

function resolveHandlerSymbolId(
  node: JsxOpenOrSelf,
  filePath: string,
  localNames: Set<string>,
  imports: Map<string, ImportBinding>,
): string | undefined {
  for (const attrName of ['onClick', 'onSubmit', 'onChange']) {
    const attr = getJsxAttribute(node, attrName);
    if (!attr) continue;
    const init = attr.getInitializer();
    if (!init || !Node.isJsxExpression(init)) continue;
    const expr = init.getExpression();
    if (!expr || !Node.isIdentifier(expr)) continue;
    const ident = expr.getText();
    if (localNames.has(ident)) {
      return `symbol:${filePath}#${ident}`;
    }
    const imported = imports.get(ident);
    if (imported) {
      return `symbol:${imported.sourcePath}#${imported.exportedName}`;
    }
    // Check nested function declarations inside the enclosing component
    let cur: Node | undefined = node.getParent();
    while (cur) {
      if (Node.isBlock(cur)) {
        for (const stmt of cur.getStatements()) {
          if (Node.isFunctionDeclaration(stmt) && stmt.getName() === ident) {
            return `symbol:${filePath}#${ident}`;
          }
          if (Node.isVariableStatement(stmt)) {
            for (const decl of stmt.getDeclarationList().getDeclarations()) {
              if (decl.getName() === ident) {
                return `symbol:${filePath}#${ident}`;
              }
            }
          }
        }
      }
      cur = cur.getParent();
    }
  }
  return undefined;
}

function inferImplicitRole(tag: string, node: JsxOpenOrSelf): string | undefined {
  switch (tag) {
    case 'button':
      return 'button';
    case 'a':
    case 'Link':
    case 'NavLink': {
      const href = getJsxAttribute(node, 'href');
      const to = getJsxAttribute(node, 'to');
      return href || to ? 'link' : undefined;
    }
    case 'form':
      return 'form';
    case 'select':
      return 'combobox';
    case 'textarea':
      return 'textbox';
    case 'input': {
      const typeAttr = extractStaticStringAttr(node, 'type');
      const inputType = typeAttr.value?.toLowerCase() ?? 'text';
      if (inputType === 'checkbox') return 'checkbox';
      if (inputType === 'radio') return 'radio';
      if (inputType === 'number') return 'spinbutton';
      if (inputType === 'submit' || inputType === 'button' || inputType === 'reset') return 'button';
      if (inputType === 'search') return 'searchbox';
      return 'textbox';
    }
    default:
      return undefined;
  }
}

interface LabelInfo {
  text: string | undefined;
  dynamic: boolean;
  /** Source lines of the <label> element, cited as evidence for the accessible name. */
  lineStart: number;
  lineEnd: number;
}

function collectHtmlForLabels(sf: SourceFile): Map<string, LabelInfo> {
  const labels = new Map<string, LabelInfo>();
  for (const el of sf.getDescendantsOfKind(SyntaxKind.JsxElement)) {
    const opening = el.getOpeningElement();
    if (opening.getTagNameNode().getText() !== 'label') continue;
    const htmlFor = extractStaticStringAttr(opening, 'htmlFor');
    if (htmlFor.present && !htmlFor.dynamic && htmlFor.value !== undefined) {
      const textRes = collectJsxChildrenText(el);
      labels.set(htmlFor.value, { text: textRes.text, dynamic: textRes.dynamic, lineStart: el.getStartLineNumber(), lineEnd: el.getEndLineNumber() });
    }
  }
  return labels;
}

function getTagName(node: JsxOpenOrSelf): string {
  return node.getTagNameNode().getText();
}

function isIntrinsicTag(tag: string): boolean {
  return /^[a-z]/.test(tag);
}

/**
 * Extracts a deterministic UI inventory (routes, interactive/identifiable UI elements,
 * and static-analysis limitations) from source files using an in-memory ts-morph project.
 * Never touches the filesystem and never evaluates code.
 */
export function extractUiInventory(
  files: ReadonlyArray<SourceFileInput>,
  opts: ExtractUiInventoryOptions,
): UiInventory {
  const snapshotId = SnapshotId.parse(opts.snapshotId);

  const normalizedFiles = files
    .map((f) => ({ path: toRepoPath(f.path), content: f.content }))
    .filter((f) => hasSourceExtension(f.path))
    .sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));

  const knownPaths = new Set(normalizedFiles.map((f) => f.path));

  const project = new Project({
    useInMemoryFileSystem: true,
    compilerOptions: {
      jsx: ts.JsxEmit.ReactJSX,
      target: ts.ScriptTarget.ES2023,
      module: ts.ModuleKind.ESNext,
      allowJs: true,
    },
  });

  const sourceFiles = new Map<string, SourceFile>();
  for (const file of normalizedFiles) {
    const sf = project.createSourceFile(`/${file.path}`, file.content);
    sourceFiles.set(file.path, sf);
  }

  const routes: RouteRecord[] = [];
  const routeIdByComponentFile = new Map<string, string>();
  const routeIdByComponentKey = new Map<string, string>();
  const limitationsSet = new Set<string>();

  const importMaps = new Map<string, Map<string, ImportBinding>>();
  for (const [filePath, sf] of sourceFiles) {
    importMaps.set(filePath, collectImportBindings(sf, filePath, knownPaths));
  }

  // Pass 1: Detect React Router <Route path={...} element={<Comp />} />
  for (const [filePath, sf] of sourceFiles) {
    const imports = importMaps.get(filePath) ?? new Map<string, ImportBinding>();
    const jsxNodes: JsxOpenOrSelf[] = [
      ...sf.getDescendantsOfKind(SyntaxKind.JsxSelfClosingElement),
      ...sf.getDescendantsOfKind(SyntaxKind.JsxOpeningElement),
    ].sort((a, b) => a.getStart() - b.getStart());

    for (const node of jsxNodes) {
      if (getTagName(node) !== 'Route') continue;
      const outer = Node.isJsxOpeningElement(node) ? node.getParent() : node;
      const lineStart = outer.getStartLineNumber();
      const lineEnd = outer.getEndLineNumber();

      const pathAttr = extractStaticStringAttr(node, 'path');
      if (!pathAttr.present || pathAttr.dynamic || pathAttr.value === undefined) {
        limitationsSet.add(`Dynamic or missing route path in ${filePath}:${lineStart}`);
        continue;
      }
      if (!ROUTE_PATH_REGEX.test(pathAttr.value)) {
        limitationsSet.add(`Unsupported route path "${pathAttr.value}" in ${filePath}:${lineStart}`);
        continue;
      }

      const { componentName, dynamic: dynamicElem } = extractRouteElementComponent(node);
      if (dynamicElem) {
        limitationsSet.add(`Dynamic route element expression for "${pathAttr.value}" in ${filePath}:${lineStart}`);
      }

      const routeId = stableId('route', {
        snapshotId,
        path: pathAttr.value,
        componentName,
      });
      const evidenceId = opts.evidenceIdFor({ path: filePath, lineStart, lineEnd });

      const record = RouteRecord.parse({
        id: routeId,
        snapshotId,
        path: pathAttr.value,
        componentName,
        evidenceIds: [evidenceId],
      });
      routes.push(record);

      if (componentName !== null) {
        const imported = imports.get(componentName);
        if (imported) {
          routeIdByComponentKey.set(`${imported.sourcePath}#${componentName}`, routeId);
          if (!routeIdByComponentFile.has(imported.sourcePath)) {
            routeIdByComponentFile.set(imported.sourcePath, routeId);
          }
        } else {
          routeIdByComponentKey.set(`${filePath}#${componentName}`, routeId);
        }
      }
    }
  }

  // Pass 2: Extract interactive / identifiable UI elements
  const elements: UIElement[] = [];

  for (const [filePath, sf] of sourceFiles) {
    const imports = importMaps.get(filePath) ?? new Map<string, ImportBinding>();
    const localNames = collectLocalDeclarations(sf);
    const htmlForLabels = collectHtmlForLabels(sf);

    const jsxNodes: JsxOpenOrSelf[] = [
      ...sf.getDescendantsOfKind(SyntaxKind.JsxSelfClosingElement),
      ...sf.getDescendantsOfKind(SyntaxKind.JsxOpeningElement),
    ].sort((a, b) => a.getStart() - b.getStart());

    let elementIndex = 0;

    for (const node of jsxNodes) {
      const tag = getTagName(node);
      if (tag === 'Route' || tag === 'Routes' || tag === 'BrowserRouter') continue;

      const roleAttr = extractStaticStringAttr(node, 'role');
      const testIdAttr = extractStaticStringAttr(node, 'data-testid');
      const ariaLabelAttr = extractStaticStringAttr(node, 'aria-label');
      const idAttr = extractStaticStringAttr(node, 'id');
      const nameAttr = extractStaticStringAttr(node, 'name');
      const toAttr = extractStaticStringAttr(node, 'to');
      const associatedLabel =
        idAttr.present && !idAttr.dynamic && idAttr.value !== undefined
          ? htmlForLabels.get(idAttr.value)
          : undefined;

      const isLinkComp = tag === 'Link' || tag === 'NavLink';
      const include =
        INTERACTIVE_TAGS.has(tag) ||
        roleAttr.present ||
        testIdAttr.present ||
        ariaLabelAttr.present ||
        associatedLabel !== undefined ||
        (isLinkComp && toAttr.present);

      if (!include) continue;
      if (!isIntrinsicTag(tag) && !isLinkComp && !roleAttr.present && !testIdAttr.present && !ariaLabelAttr.present) {
        continue;
      }

      const outer = Node.isJsxOpeningElement(node) ? node.getParent() : node;
      const lineStart = outer.getStartLineNumber();
      const lineEnd = outer.getEndLineNumber();

      const componentName = findEnclosingComponentName(node) ?? 'module';
      const componentId = stableId('cmp', { path: filePath, componentName });
      const routeId =
        routeIdByComponentKey.get(`${filePath}#${componentName}`) ??
        routeIdByComponentFile.get(filePath) ??
        null;

      const uncertainty: string[] = [];
      const conditional = isConditionallyRendered(outer);
      if (conditional) {
        uncertainty.push('conditionally rendered');
      }

      // Role
      let role: string | undefined;
      if (roleAttr.present) {
        if (roleAttr.dynamic) {
          uncertainty.push('dynamic role attribute');
          limitationsSet.add(`Dynamic role attribute on <${tag}> in ${filePath}:${lineStart}`);
        } else {
          role = roleAttr.value;
        }
      } else {
        role = inferImplicitRole(tag, node);
      }

      // Test ID
      let testId: string | undefined;
      if (testIdAttr.present) {
        if (testIdAttr.dynamic) {
          uncertainty.push('dynamic data-testid expression');
          limitationsSet.add(`Dynamic data-testid expression on <${tag}> in ${filePath}:${lineStart}`);
        } else {
          testId = testIdAttr.value;
        }
      }

      // Label & accessible name
      let label: string | undefined;
      let name: string | undefined;
      let labelSpan: { lineStart: number; lineEnd: number } | undefined;

      if (associatedLabel) {
        if (associatedLabel.dynamic) {
          uncertainty.push('dynamic associated label text');
          limitationsSet.add(`Dynamic label text for #${idAttr.value ?? ''} in ${filePath}:${lineStart}`);
        } else if (associatedLabel.text !== undefined) {
          label = associatedLabel.text;
          name = associatedLabel.text;
          labelSpan = { lineStart: associatedLabel.lineStart, lineEnd: associatedLabel.lineEnd };
        }
      }

      if (ariaLabelAttr.present) {
        if (ariaLabelAttr.dynamic) {
          uncertainty.push('dynamic aria-label expression');
          limitationsSet.add(`Dynamic aria-label expression on <${tag}> in ${filePath}:${lineStart}`);
          name = undefined;
        } else if (ariaLabelAttr.value !== undefined) {
          name = ariaLabelAttr.value;
          label ??= ariaLabelAttr.value;
        }
      } else if (!CONTAINER_TAGS.has(tag) && !['input', 'select', 'textarea'].includes(tag)) {
        if (Node.isJsxOpeningElement(node)) {
          const textRes = collectJsxChildrenText(outer);
          if (textRes.dynamic) {
            name = undefined;
            uncertainty.push('dynamic text expression');
            limitationsSet.add(`Dynamic text expression in <${tag}> at ${filePath}:${lineStart}`);
          } else if (textRes.text !== undefined) {
            name = textRes.text;
          }
        }
      }

      // Field name
      let fieldName: string | undefined;
      if (nameAttr.present) {
        if (nameAttr.dynamic) {
          uncertainty.push('dynamic name attribute');
        } else {
          fieldName = nameAttr.value;
        }
      }

      // Handler
      const handlerSymbolId = resolveHandlerSymbolId(node, filePath, localNames, imports);

      // Navigation target
      let navigatesTo: string | undefined;
      if (toAttr.present) {
        if (toAttr.dynamic) {
          uncertainty.push('dynamic navigation target');
          limitationsSet.add(`Dynamic navigation target on <${tag}> in ${filePath}:${lineStart}`);
        } else {
          navigatesTo = toAttr.value;
        }
      }

      const id = stableId('ui', {
        snapshotId,
        path: filePath,
        componentId,
        tag,
        lineStart,
        lineEnd,
        index: elementIndex++,
      });

      const evidenceId = opts.evidenceIdFor({ path: filePath, lineStart, lineEnd });
      const labelEvidenceId =
        labelSpan && (labelSpan.lineStart < lineStart || labelSpan.lineEnd > lineEnd)
          ? opts.evidenceIdFor({ path: filePath, ...labelSpan })
          : undefined;

      const element = UIElement.parse({
        id,
        snapshotId,
        routeId,
        componentId,
        evidenceIds: labelEvidenceId ? [evidenceId, labelEvidenceId] : [evidenceId],
        tag,
        ...(role === undefined ? {} : { role }),
        ...(name === undefined ? {} : { name }),
        ...(testId === undefined ? {} : { testId }),
        ...(label === undefined ? {} : { label }),
        ...(fieldName === undefined ? {} : { fieldName }),
        ...(handlerSymbolId === undefined ? {} : { handlerSymbolId }),
        ...(navigatesTo === undefined ? {} : { navigatesTo }),
        conditional,
        uncertainty,
      });

      elements.push(element);
    }
  }

  return {
    routes,
    elements,
    limitations: [...limitationsSet].sort(),
  };
}

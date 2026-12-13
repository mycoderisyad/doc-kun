/**
 * Scan exclusion and secret policies. Pure functions, no IO.
 */

export interface ExclusionDecision {
  excluded: boolean;
  category?: string;
  reason?: string;
}

interface Rule {
  category: string;
  reason: string;
  test: (path: string, segments: string[], base: string) => boolean;
}

const DIR_RULES: Array<[string, string]> = [
  ['.git', 'version-control internals'],
  ['.doc-kun', 'doc-kun internal state'],
  ['node_modules', 'installed dependencies'],
  ['.pnpm-store', 'package store'],
  ['dist', 'build output'],
  ['build', 'build output'],
  ['out', 'build output'],
  ['coverage', 'test coverage output'],
  ['.next', 'framework build cache'],
  ['.turbo', 'build cache'],
  ['.cache', 'cache'],
  ['.vite', 'build cache'],
  ['vendor', 'vendored third-party code'],
  ['test-results', 'test runner output'],
  ['playwright-report', 'test runner output'],
  ['.work', 'fixture/runtime work directory'],
];

const BINARY_EXT = new Set([
  'png', 'jpg', 'jpeg', 'gif', 'webp', 'ico', 'bmp', 'tiff', 'pdf', 'docx', 'xlsx', 'pptx', 'zip', 'gz', 'tgz', 'bz2', 'xz',
  '7z', 'rar', 'jar', 'war', 'exe', 'dll', 'so', 'dylib', 'bin', 'wasm', 'woff', 'woff2', 'ttf', 'otf', 'eot', 'mp3',
  'mp4', 'mov', 'avi', 'webm', 'wav', 'flac', 'psd', 'sqlite', 'sqlite3', 'db', 'class', 'o', 'a', 'pyc', 'node',
]);

const RULES: Rule[] = [
  {
    category: 'env-files',
    reason: 'environment files may contain secrets',
    test: (_p, _s, base) => base === '.env' || base.startsWith('.env.') || base.endsWith('.env'),
  },
  {
    category: 'credentials',
    reason: 'credential or key material',
    test: (_p, _s, base) =>
      /\.(pem|key|p12|pfx|jks|keystore|crt|cer|der|kdbx|asc|gpg)$/i.test(base) ||
      /^(id_rsa|id_dsa|id_ecdsa|id_ed25519)(\.pub)?$/.test(base) ||
      /^(credentials|secrets?)(\.[a-z]+)?$/i.test(base) ||
      base === '.npmrc' ||
      base === '.pypirc' ||
      base === '.netrc' ||
      base === '.htpasswd',
  },
  { category: 'database-dumps', reason: 'local database or dump', test: (_p, _s, base) => /\.(sql\.gz|dump|bak|sqlite3?|db)$/i.test(base) },
  { category: 'logs', reason: 'log files', test: (_p, _s, base) => /\.log$/i.test(base) },
  {
    category: 'minified',
    reason: 'minified/bundled output',
    test: (_p, _s, base) => /\.min\.(js|css)$/i.test(base) || /\.(js|css)\.map$/i.test(base),
  },
  {
    category: 'binary',
    reason: 'binary or media file',
    test: (_p, _s, base) => {
      const dot = base.lastIndexOf('.');
      return dot >= 0 && BINARY_EXT.has(base.slice(dot + 1).toLowerCase());
    },
  },
  {
    category: 'lockfiles',
    reason: 'large lockfile (metadata only)',
    test: (_p, _s, base) => ['pnpm-lock.yaml', 'package-lock.json', 'yarn.lock', 'bun.lockb', 'Cargo.lock', 'poetry.lock', 'composer.lock'].includes(base),
  },
];

export interface PolicyOptions {
  include?: string[];
  exclude?: string[];
  /** Extra excluded directory prefixes (e.g. configured output dir). */
  excludeDirs?: string[];
}

/** Minimal glob: `*` (no slash), `**` (any), `?`. */
export function globToRegExp(glob: string): RegExp {
  let re = '';
  for (let i = 0; i < glob.length; i++) {
    const ch = glob[i] ?? '';
    if (ch === '*') {
      if (glob[i + 1] === '*') {
        re += '.*';
        i++;
        if (glob[i + 1] === '/') i++;
      } else re += '[^/]*';
    } else if (ch === '?') re += '[^/]';
    else re += ch.replace(/[.+^${}()|[\]\\]/g, '\\$&');
  }
  return new RegExp(`^${re}$`);
}

export function classifyPath(path: string, opts: PolicyOptions = {}): ExclusionDecision {
  const segments = path.split('/');
  const base = segments[segments.length - 1] ?? path;
  for (const glob of opts.exclude ?? []) {
    if (globToRegExp(glob).test(path)) return { excluded: true, category: 'user-excluded', reason: `matches exclude "${glob}"` };
  }
  for (const dir of opts.excludeDirs ?? []) {
    const clean = dir.replace(/\/+$/, '');
    if (clean !== '' && (path === clean || path.startsWith(`${clean}/`))) {
      return { excluded: true, category: 'generated-output', reason: `inside configured output "${clean}"` };
    }
  }
  const explicitlyIncluded = (opts.include ?? []).some((g) => globToRegExp(g).test(path));
  for (const segment of segments.slice(0, -1)) {
    const rule = DIR_RULES.find(([name]) => name === segment);
    if (rule && !explicitlyIncluded) return { excluded: true, category: `dir:${rule[0]}`, reason: rule[1] };
  }
  for (const rule of RULES) {
    // Secrets can never be re-included by an include glob.
    if (rule.test(path, segments, base) && (!explicitlyIncluded || rule.category === 'env-files' || rule.category === 'credentials')) {
      return { excluded: true, category: rule.category, reason: rule.reason };
    }
  }
  return { excluded: false };
}

export interface SecretFinding {
  rule: string;
  line: number;
}

const SECRET_PATTERNS: Array<[string, RegExp]> = [
  ['private-key-block', /-----BEGIN (?:RSA |EC |DSA |OPENSSH |PGP )?PRIVATE KEY-----/],
  ['aws-access-key', /\bAKIA[0-9A-Z]{16}\b/],
  ['github-token', /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{36,}\b|\bgithub_pat_[A-Za-z0-9_]{40,}\b/],
  ['openai-style-key', /\bsk-(?:proj-|live-|test-)?[A-Za-z0-9_-]{20,}\b/],
  ['slack-token', /\bxox[abprs]-[A-Za-z0-9-]{10,}\b/],
  ['google-api-key', /\bAIza[0-9A-Za-z_-]{35}\b/],
  ['stripe-key', /\b(?:sk|rk)_(?:live|test)_[A-Za-z0-9]{20,}\b/],
  ['jwt', /\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/],
  ['doc-kun-fixture-secret', /FAKE-FIXTURE-SECRET/],
  [
    'generic-assignment',
    /\b(?:api[_-]?key|secret|token|password|passwd|client[_-]?secret)\b["']?\s*[:=]\s*["'][A-Za-z0-9+/_\-.]{16,}["']/i,
  ],
];

/** Scan text for likely secrets. Returns rule names and 1-based lines (never the secret value). */
export function scanSecrets(text: string): SecretFinding[] {
  const findings: SecretFinding[] = [];
  const lines = text.split(/\r?\n/);
  lines.forEach((line, index) => {
    for (const [rule, pattern] of SECRET_PATTERNS) {
      if (pattern.test(line)) findings.push({ rule, line: index + 1 });
    }
  });
  return findings;
}

/** Replace secret-looking substrings before any text leaves the machine or enters an export. */
export function redactSecrets(text: string): string {
  let out = text;
  for (const [, pattern] of SECRET_PATTERNS) {
    out = out.replace(new RegExp(pattern.source, pattern.flags.includes('g') ? pattern.flags : `${pattern.flags}g`), '[REDACTED]');
  }
  return out;
}

export function isProbablyBinary(bytes: Uint8Array): boolean {
  const n = Math.min(bytes.length, 8000);
  for (let i = 0; i < n; i++) if (bytes[i] === 0) return true;
  return false;
}

export const LANGUAGE_BY_EXT: Record<string, string> = {
  ts: 'typescript', tsx: 'typescript', mts: 'typescript', cts: 'typescript',
  js: 'javascript', jsx: 'javascript', mjs: 'javascript', cjs: 'javascript',
  json: 'json', md: 'markdown', mdx: 'markdown', yml: 'yaml', yaml: 'yaml', css: 'css', scss: 'css', html: 'html',
  py: 'python', go: 'go', rs: 'rust', java: 'java', kt: 'kotlin', rb: 'ruby', php: 'php', cs: 'csharp', swift: 'swift',
  sql: 'sql', sh: 'shell', bash: 'shell', zsh: 'shell', ksh: 'shell', toml: 'toml',
  c: 'c', h: 'c', cc: 'cpp', cpp: 'cpp', cxx: 'cpp', hpp: 'cpp', hh: 'cpp', hxx: 'cpp',
  dart: 'dart', slint: 'slint', kts: 'kotlin', scala: 'scala', sc: 'scala', lua: 'lua', ex: 'elixir', exs: 'elixir',
  zig: 'zig', ps1: 'powershell', psm1: 'powershell', m: 'objective-c', mm: 'objective-c', vue: 'vue', svelte: 'svelte',
  sol: 'solidity', r: 'r', jl: 'julia', hs: 'haskell', erl: 'erlang', clj: 'clojure', cljs: 'clojure',
  groovy: 'groovy', gradle: 'groovy', pl: 'perl', pm: 'perl', fs: 'fsharp', fsx: 'fsharp', ml: 'ocaml', mli: 'ocaml',
  nim: 'nim', cr: 'crystal', vb: 'visual-basic', pas: 'pascal', proto: 'protobuf', graphql: 'graphql', gql: 'graphql',
};

export function languageOf(path: string): string {
  const base = path.split('/').pop() ?? path;
  const dot = base.lastIndexOf('.');
  if (dot < 0) return 'text';
  return LANGUAGE_BY_EXT[base.slice(dot + 1).toLowerCase()] ?? 'text';
}

/** Languages indexed at declaration level. Other code files are indexed as files only. */
export const PARSED_LANGUAGES = new Set([
  'typescript', 'javascript', 'rust', 'python', 'go', 'java', 'csharp', 'c', 'cpp', 'php', 'ruby', 'swift', 'dart', 'shell', 'slint',
]);

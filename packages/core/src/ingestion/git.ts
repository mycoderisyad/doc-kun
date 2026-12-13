import { execFile } from 'node:child_process';
import { DocKunError } from '@doc-kun/contracts';

/**
 * Shell-free Git CLI wrapper. Every call:
 * - passes arguments as an array (no shell interpolation),
 * - disables hooks, prompts, system/global config, filters-by-default, fsmonitor and pagers,
 * - is bounded by a timeout and output size.
 */
export interface GitOptions {
  timeoutMs?: number;
  maxBuffer?: number;
  signal?: AbortSignal;
  input?: string;
  /** Return raw bytes instead of utf8 text. */
  binary?: boolean;
}

const SAFE_CONFIG = [
  '-c', 'core.hooksPath=.doc-kun-no-hooks',
  '-c', 'core.fsmonitor=false',
  '-c', 'core.quotePath=false',
  '-c', 'core.symlinks=false',
  '-c', 'core.autocrlf=false',
  '-c', 'protocol.file.allow=never',
  '-c', 'protocol.ext.allow=never',
  '-c', 'credential.helper=',
  '-c', 'diff.external=',
  '-c', 'log.showSignature=false',
];

export function safeGitEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {
    GIT_TERMINAL_PROMPT: '0',
    GIT_ASKPASS: '',
    SSH_ASKPASS: '',
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_CONFIG_GLOBAL: process.platform === 'win32' ? 'NUL' : '/dev/null',
    GIT_LFS_SKIP_SMUDGE: '1',
    GIT_PAGER: 'cat',
    GIT_OPTIONAL_LOCKS: '0',
    LANG: 'C',
    LC_ALL: 'C',
  };
  for (const key of ['PATH', 'Path', 'SystemRoot', 'TEMP', 'TMP', 'HOME', 'USERPROFILE']) {
    const value = process.env[key];
    if (value !== undefined) env[key] = value;
  }
  return env;
}

export class Git {
  constructor(
    readonly cwd: string,
    private readonly executable = 'git',
  ) {}

  run(args: string[], opts?: GitOptions & { binary?: false }): Promise<string>;
  run(args: string[], opts: GitOptions & { binary: true }): Promise<Buffer>;
  run(args: string[], opts: GitOptions = {}): Promise<string | Buffer> {
    return new Promise((resolve, reject) => {
      const child = execFile(
        this.executable,
        [...SAFE_CONFIG, ...args],
        {
          cwd: this.cwd,
          env: safeGitEnv(),
          encoding: opts.binary ? 'buffer' : 'utf8',
          maxBuffer: opts.maxBuffer ?? 256 * 1024 * 1024,
          timeout: opts.timeoutMs ?? 120_000,
          windowsHide: true,
          shell: false,
          ...(opts.signal ? { signal: opts.signal } : {}),
        },
        (error, stdout, stderr) => {
          if (error) {
            const msg = Buffer.isBuffer(stderr) ? stderr.toString('utf8') : String(stderr);
            reject(
              new DocKunError(opts.signal?.aborted ? 'cancelled' : 'execution_failed', `git ${args[0] ?? ''} failed: ${msg.trim().slice(0, 500)}`, {
                cause: error,
              }),
            );
            return;
          }
          resolve(stdout);
        },
      );
      if (opts.input !== undefined) {
        child.stdin?.end(opts.input);
      }
    });
  }

  async isRepository(): Promise<boolean> {
    try {
      // A bare clone returns "false" for the first flag with a successful exit.
      const out = await this.run(['rev-parse', '--is-inside-work-tree', '--is-bare-repository']);
      return out.trim().split(/\s+/).includes('true');
    } catch {
      return false;
    }
  }

  /** Resolve a ref to a full commit SHA. Rejects option-like or malformed refs. */
  async resolveCommit(ref: string): Promise<string> {
    assertSafeRef(ref);
    try {
      const sha = (await this.run(['rev-parse', '--verify', '--quiet', '--end-of-options', `${ref}^{commit}`])).trim();
      if (!/^[0-9a-f]{40}$/.test(sha)) throw new Error('not a sha');
      return sha;
    } catch (cause) {
      throw new DocKunError('not_found', `Git ref "${ref}" does not resolve to a commit`, {
        hint: 'Check the tag/branch name with `git tag` / `git branch`.',
        cause,
      });
    }
  }

  /** Whether a ref names a tag (fixed), a branch (moves) or neither (a commit). */
  async refKind(ref: string): Promise<'tag' | 'branch' | 'commit'> {
    assertSafeRef(ref);
    const exists = async (full: string) => {
      try {
        await this.run(['show-ref', '--verify', '--quiet', full]);
        return true;
      } catch {
        return false;
      }
    };
    if (await exists(`refs/tags/${ref}`)) return 'tag';
    if ((await exists(`refs/heads/${ref}`)) || (await exists(`refs/remotes/${ref}`))) return 'branch';
    return 'commit';
  }

  async headRef(): Promise<string | null> {
    try {
      return (await this.run(['symbolic-ref', '--short', '-q', 'HEAD'])).trim() || null;
    } catch {
      return null;
    }
  }

  /** List tracked files of a commit tree: mode, type, blob sha, size, path (NUL separated). */
  async lsTree(commit: string): Promise<TreeEntry[]> {
    assertSha(commit);
    const out = await this.run(['ls-tree', '-r', '-z', '--long', '--full-tree', commit]);
    const entries: TreeEntry[] = [];
    for (const record of out.split('\0')) {
      if (record === '') continue;
      const tab = record.indexOf('\t');
      const meta = record.slice(0, tab).trim().split(/\s+/);
      const path = record.slice(tab + 1);
      const [mode, type, sha, size] = meta;
      if (mode === undefined || type === undefined || sha === undefined) continue;
      entries.push({ mode, type, sha, size: size === '-' || size === undefined ? 0 : Number(size), path });
    }
    return entries;
  }

  /** Read many blobs efficiently via `cat-file --batch`. */
  async readBlobs(shas: string[]): Promise<Map<string, Buffer>> {
    const result = new Map<string, Buffer>();
    const unique = [...new Set(shas)];
    const chunkSize = 500;
    for (let i = 0; i < unique.length; i += chunkSize) {
      const chunk = unique.slice(i, i + chunkSize);
      chunk.forEach(assertSha);
      const out = await this.run(['cat-file', '--batch'], { binary: true, input: `${chunk.join('\n')}\n` });
      let offset = 0;
      while (offset < out.length) {
        const nl = out.indexOf(0x0a, offset);
        if (nl < 0) break;
        const header = out.subarray(offset, nl).toString('utf8');
        const [sha, type, sizeText] = header.split(' ');
        if (type === 'missing' || sha === undefined || sizeText === undefined) {
          offset = nl + 1;
          continue;
        }
        const size = Number(sizeText);
        const start = nl + 1;
        result.set(sha, Buffer.from(out.subarray(start, start + size)));
        offset = start + size + 1;
      }
    }
    return result;
  }

  async isDirty(): Promise<boolean> {
    const out = await this.run(['status', '--porcelain=v1', '-z', '--untracked-files=normal']);
    return out.length > 0;
  }

  /** Tracked + untracked-not-ignored working tree files (for dirty preview). */
  async workingTreeFiles(): Promise<string[]> {
    const out = await this.run(['ls-files', '-z', '--cached', '--others', '--exclude-standard']);
    return [...new Set(out.split('\0').filter((p) => p !== ''))].sort();
  }

  async branchTips() {
    const out = await this.run(['for-each-ref','--format=%(objectname)%00%(refname)','refs/heads','refs/remotes']);
    const tips = new Map<string,string[]>();
    for (const line of out.split('\n')) {
      const [sha, ref] = line.split('\0');
      if (!sha || !ref || ref.endsWith('/HEAD')) continue;
      const names = tips.get(sha) ?? [];
      names.push(ref.replace(/^refs\/(heads|remotes)\//,''));
      tips.set(sha,names);
    }
    return tips;
  }

  async tags(): Promise<Array<{ name: string; commitSha: string; date: string | null }>> {
    const out = await this.run([
      'for-each-ref', '--format=%(refname:short)%00%(*objectname)%00%(objectname)%00%(creatordate:iso-strict)', 'refs/tags',
    ]);
    return out
      .split('\n')
      .filter((l) => l.trim() !== '')
      .map((line) => {
        const [name = '', peeled = '', direct = '', date = ''] = line.split('\0');
        return { name, commitSha: peeled || direct, date: date || null };
      })
      .filter((t) => /^[0-9a-f]{40}$/.test(t.commitSha));
  }

  /** First-parent and full DAG log up to `limit` commits reachable from `to` (excluding `from` ancestors). */
  async log(to: string, opts: { from?: string; limit: number }): Promise<CommitInfo[]> {
    assertSha(to);
    const range = opts.from ? `${assertSha(opts.from)}..${to}` : to;
    const fmt = '%H%x00%P%x00%an%x00%aI%x00%cI%x00%s%x00%b%x1e';
    const out = await this.run(['log', `--max-count=${Math.max(0, opts.limit)}`, '--topo-order', `--format=${fmt}`, range, '--']);
    return out
      .split('\x1e')
      .map((r) => r.replace(/^\n/, ''))
      .filter((r) => r.trim() !== '')
      .map((record) => {
        const [sha = '', parents = '', author = '', authoredAt = '', committedAt = '', subject = '', body = ''] = record.split('\0');
        return {
          sha,
          parents: parents.split(' ').filter((p) => p !== ''),
          author,
          authoredAt,
          committedAt,
          subject,
          body: body.trim(),
        };
      });
  }

  async countCommits(to: string, from?: string): Promise<number> {
    const range = from ? `${assertSha(from)}..${assertSha(to)}` : assertSha(to);
    return Number((await this.run(['rev-list', '--count', range, '--'])).trim());
  }

  /** Name-status diff with rename detection between two commits (NUL separated). */
  async diffNameStatus(from: string, to: string): Promise<FileChange[]> {
    assertSha(from);
    assertSha(to);
    const out = await this.run(['diff', '--no-ext-diff', '--no-textconv', '-z', '--name-status', '-M', from, to, '--']);
    const parts = out.split('\0').filter((p) => p !== '');
    const changes: FileChange[] = [];
    for (let i = 0; i < parts.length; ) {
      const status = parts[i++] ?? '';
      if (status.startsWith('R') || status.startsWith('C')) {
        const oldPath = parts[i++] ?? '';
        const path = parts[i++] ?? '';
        changes.push({ change: status.startsWith('R') ? 'renamed' : 'added', path, oldPath, similarity: Number(status.slice(1)) || null });
      } else {
        const path = parts[i++] ?? '';
        const change = status === 'A' ? 'added' : status === 'D' ? 'deleted' : 'modified';
        changes.push({ change, path, oldPath: null, similarity: null });
      }
    }
    return changes;
  }

  /** Unified diff text for one path between two commits. */
  async diffPatch(from: string, to: string, path: string, oldPath?: string | null): Promise<string> {
    assertSha(from);
    assertSha(to);
    const paths = oldPath && oldPath !== path ? [oldPath, path] : [path];
    return this.run(['diff', '--no-ext-diff', '--no-textconv', '--no-color', '-M', '--unified=3', from, to, '--', ...paths]);
  }

  async isShallow(): Promise<boolean> {
    return (await this.run(['rev-parse', '--is-shallow-repository'])).trim() === 'true';
  }
}

export interface TreeEntry {
  mode: string;
  type: string;
  sha: string;
  size: number;
  path: string;
}

export interface CommitInfo {
  sha: string;
  parents: string[];
  author: string;
  authoredAt: string;
  committedAt: string;
  subject: string;
  body: string;
}

export interface FileChange {
  change: 'added' | 'modified' | 'deleted' | 'renamed';
  path: string;
  oldPath: string | null;
  similarity: number | null;
}

export function assertSafeRef(ref: string): string {
  if (
    ref.length === 0 ||
    ref.length > 256 ||
    ref.startsWith('-') ||
    !/^[A-Za-z0-9._/~^@{}-]+$/.test(ref) ||
    ref.includes('..') ||
    ref.includes('@{-')
  ) {
    throw new DocKunError('invalid_input', `Unsafe or malformed Git ref: ${JSON.stringify(ref)}`);
  }
  return ref;
}

export function assertSha(sha: string): string {
  if (!/^[0-9a-f]{40}$/.test(sha)) throw new DocKunError('invalid_input', `Expected a full commit SHA, got ${JSON.stringify(sha)}`);
  return sha;
}

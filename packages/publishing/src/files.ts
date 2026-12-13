import { lstat, readdir, readFile, rename, mkdir, writeFile, rm } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { dirname, join, relative, resolve, isAbsolute, sep } from 'node:path';
import { z } from 'zod';
import { DocKunError, RepoPath, Sha256Hex, canonicalJson, sha256 } from '@doc-kun/contracts';

const marker = '.doc-kun-export.json';
const Inventory = z.strictObject({
  schemaVersion: z.literal(1),
  files: z.record(RepoPath, Sha256Hex),
  directories: z.array(RepoPath),
});
function conflict(): never {
  throw new DocKunError(
    'conflict',
    'Export directory is unmanaged, unsafe or has been edited. Choose a new directory.',
  );
}

export async function entries(root: string) {
  const files: string[] = [],
    directories: string[] = [];
  async function walk(prefix: string) {
    for (const item of await readdir(join(root, prefix), { withFileTypes: true })) {
      const name = prefix ? prefix + '/' + item.name : item.name;
      if (name === '__proto__' || !RepoPath.safeParse(name).success) conflict();
      if (item.isDirectory()) {
        directories.push(name);
        await walk(name);
      } else if (item.isFile()) files.push(name);
      else conflict();
    }
  }
  if (!(await lstat(root)).isDirectory()) conflict();
  await walk('');
  return { files: files.sort(), directories: directories.sort() };
}

async function inventory(root: string) {
  const { files, directories } = await entries(root);
  const hashes: Record<string, string> = Object.create(null);
  for (const file of files) if (file !== marker) hashes[file] = sha256(await readFile(join(root, file)));
  return { schemaVersion: 1 as const, files: hashes, directories };
}

async function inspect(path: string) {
  try {
    return await lstat(path);
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return;
    throw error;
  }
}
export async function managed(root: string) {
  const stat = await inspect(root);
  if (!stat) return;
  if (!stat.isDirectory()) conflict();
  if (!(await readdir(root)).length) return;
  if (!(await inspect(join(root, marker)))?.isFile()) conflict();
  const current = await inventory(root);
  try {
    const record = Inventory.parse(JSON.parse(await readFile(join(root, marker), 'utf8')));
    if (canonicalJson(record) !== canonicalJson(current)) conflict();
  } catch {
    conflict();
  }
  return current;
}

// Single writer. Stage and destination must be disjoint directories on the same volume.
export async function publishAtomically(stagingDir: string, finalDir: string): Promise<void> {
  const stage = resolve(stagingDir),
    final = resolve(finalDir);
  const separate = (a: string, b: string) => {
    const rel = relative(a, b);
    return isAbsolute(rel) || rel.startsWith('..' + sep);
  };
  if (!separate(stage, final) || !separate(final, stage)) conflict();
  const previous = await managed(final);
  if (!(await lstat(stage)).isDirectory()) conflict();
  if (await inspect(join(stage, marker))) await managed(stage);
  else await writeFile(join(stage, marker), JSON.stringify(await inventory(stage)), { flag: 'wx' });
  await mkdir(dirname(final), { recursive: true });
  const backup = join(dirname(final), '.doc-kun-backup-' + randomUUID());
  const exists = await inspect(final);
  if (exists) await rename(final, backup);
  try {
    if (exists && canonicalJson((await managed(backup)) ?? null) !== canonicalJson(previous ?? null)) conflict();
    await rename(stage, final);
  } catch (error) {
    if (exists) await rename(backup, final);
    throw error;
  }
  if (exists) await rm(backup, { recursive: true });
}

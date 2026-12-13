import { fileURLToPath } from 'node:url';

const pkg = (name: string): string => fileURLToPath(new URL(`./packages/${name}/src/index.ts`, import.meta.url));

/** Tests import workspace packages from source, not dist. */

export const aliases = {
  '@doc-kun/contracts': pkg('contracts'),
  '@doc-kun/core': pkg('core'),
  '@doc-kun/visual': pkg('visual'),
  '@doc-kun/publishing': pkg('publishing'),
};

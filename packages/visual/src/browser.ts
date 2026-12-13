import { existsSync, readdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { chromium, type Browser } from 'playwright';

function playwrightCacheDirs(): string[] {
  const dirs: string[] = [];
  if (process.env['PLAYWRIGHT_BROWSERS_PATH']) {
    dirs.push(process.env['PLAYWRIGHT_BROWSERS_PATH']);
  }
  if (process.platform === 'win32') {
    const localAppData = process.env['LOCALAPPDATA'] ?? join(homedir(), 'AppData', 'Local');
    dirs.push(join(localAppData, 'ms-playwright'));
  } else if (process.platform === 'darwin') {
    dirs.push(join(homedir(), 'Library', 'Caches', 'ms-playwright'));
  } else {
    const xdgCache = process.env['XDG_CACHE_HOME'] ?? join(homedir(), '.cache');
    dirs.push(join(xdgCache, 'ms-playwright'));
  }
  return dirs;
}

function candidateBinaryPaths(cacheDir: string, entryName: string): string[] {
  if (process.platform === 'win32') {
    if (entryName.startsWith('chromium_headless_shell-')) {
      return [join(cacheDir, entryName, 'chrome-headless-shell-win64', 'chrome-headless-shell.exe')];
    }
    if (entryName.startsWith('chromium-')) {
      return [join(cacheDir, entryName, 'chrome-win64', 'chrome.exe')];
    }
  } else if (process.platform === 'darwin') {
    if (entryName.startsWith('chromium_headless_shell-')) {
      return [
        join(cacheDir, entryName, 'chrome-headless-shell-mac-arm64', 'chrome-headless-shell'),
        join(cacheDir, entryName, 'chrome-headless-shell-mac-x64', 'chrome-headless-shell'),
      ];
    }
    if (entryName.startsWith('chromium-')) {
      return [
        join(cacheDir, entryName, 'chrome-mac-arm64', 'Google Chrome for Testing.app', 'Contents', 'MacOS', 'Google Chrome for Testing'),
        join(cacheDir, entryName, 'chrome-mac-x64', 'Google Chrome for Testing.app', 'Contents', 'MacOS', 'Google Chrome for Testing'),
      ];
    }
  } else {
    if (entryName.startsWith('chromium_headless_shell-')) {
      return [join(cacheDir, entryName, 'chrome-headless-shell-linux64', 'chrome-headless-shell')];
    }
    if (entryName.startsWith('chromium-')) {
      return [join(cacheDir, entryName, 'chrome-linux64', 'chrome')];
    }
  }
  return [];
}

function revisionNumber(entryName: string): number {
  const m = /-(\d+)$/.exec(entryName);
  return m ? Number(m[1]) : 0;
}

/**
 * Resolves a Chromium executable path, preferring Playwright's default path and
 * falling back to installed revisions in the local ms-playwright cache.
 */
export function resolveChromiumExecutablePath(): string | undefined {
  const envPath = process.env['PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH'];
  if (envPath && existsSync(envPath)) return envPath;

  const defaultPath = chromium.executablePath();
  if (defaultPath && existsSync(defaultPath)) return defaultPath;

  for (const cacheDir of playwrightCacheDirs()) {
    if (!existsSync(cacheDir)) continue;
    const entries = readdirSync(cacheDir)
      .filter((name) => name.startsWith('chromium_headless_shell-') || name.startsWith('chromium-'))
      .sort((a, b) => {
        const revDiff = revisionNumber(b) - revisionNumber(a);
        if (revDiff !== 0) return revDiff;
        // Prefer headless shell over full chrome at identical revision
        return a.startsWith('chromium_headless_shell-') ? -1 : 1;
      });
    for (const entry of entries) {
      for (const candidate of candidateBinaryPaths(cacheDir, entry)) {
        if (existsSync(candidate)) return candidate;
      }
    }
  }

  return undefined;
}

export async function launchChromium(): Promise<Browser> {
  const executablePath = resolveChromiumExecutablePath();
  return chromium.launch({
    headless: true,
    ...(executablePath === undefined ? {} : { executablePath }),
  });
}

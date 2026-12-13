import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { credentialsPath, maskKey, readStoredApiKey, removeApiKey, resolveApiKey, saveApiKey, userConfigDir } from './credentials.js';

let dir: string;
let env: NodeJS.ProcessEnv;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'doc-kun-cred-'));
  env = { DOC_KUN_CONFIG_DIR: dir };
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe('stored SubQ key', () => {
  it('saves, reads, masks and removes the key in the user config directory', () => {
    expect(resolveApiKey(env)).toEqual({ key: undefined, source: 'none' });
    const file = saveApiKey('  sk-test-1234567890  ', env);
    expect(file).toBe(join(dir, 'credentials.json'));
    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({ subqApiKey: 'sk-test-1234567890' });
    if (process.platform !== 'win32') expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(resolveApiKey(env)).toEqual({ key: 'sk-test-1234567890', source: 'stored' });
    expect(maskKey('sk-test-1234567890')).toBe('••••7890');
    expect(removeApiKey(env)).toBe(true);
    expect(removeApiKey(env)).toBe(false);
    expect(readStoredApiKey(env)).toBeUndefined();
  });

  it('prefers SUBQ_API_KEY, but not an unfilled host placeholder or blank value', () => {
    saveApiKey('stored-key-12345678', env);
    expect(resolveApiKey({ ...env, SUBQ_API_KEY: 'env-key-12345678' })).toEqual({ key: 'env-key-12345678', source: 'environment' });
    expect(resolveApiKey({ ...env, SUBQ_API_KEY: '${user_config.subq_api_key}' }).source).toBe('stored');
    expect(resolveApiKey({ ...env, SUBQ_API_KEY: '  ' }).source).toBe('stored');
  });

  it('rejects malformed keys and a damaged credentials file', () => {
    expect(() => saveApiKey('short', env)).toThrow(/too short/);
    expect(() => saveApiKey('has space inside key', env)).toThrow(/printable/);
    writeFileSync(credentialsPath(env), '{not json');
    expect(() => readStoredApiKey(env)).toThrow(/not valid JSON/);
    writeFileSync(credentialsPath(env), JSON.stringify({ subqApiKey: 'x', extra: 1 }));
    expect(() => readStoredApiKey(env)).toThrow(/unexpected shape/);
  });

  it('uses the platform directory when no override is set', () => {
    expect(userConfigDir({ APPDATA: 'C:\\Users\\a\\AppData\\Roaming' }, 'win32')).toBe(join('C:\\Users\\a\\AppData\\Roaming', 'doc-kun'));
    expect(userConfigDir({ XDG_CONFIG_HOME: '/x/config' }, 'linux')).toBe(join('/x/config', 'doc-kun'));
    expect(userConfigDir({}, 'darwin')).toMatch(/Library[\\/]Application Support[\\/]doc-kun$/);
  });
});

import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

const roots: string[] = [];
const makeTempRoot = () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wechat-constants-test-'));
  roots.push(dir);
  return dir;
};

async function loadRealConstants() {
  return vi.importActual<typeof import('../src/lib/constants')>('../src/lib/constants');
}

beforeEach(() => {
  vi.stubEnv('WECHAT_PUBLISHER_CACHE_DIR', undefined);
  vi.stubEnv('WECHAT_PUBLISHER_STATE_DIR', undefined);
  vi.stubEnv('XDG_CACHE_HOME', undefined);
  vi.stubEnv('XDG_STATE_HOME', undefined);
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  for (const dir of roots.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('XDG cache and state paths', () => {
  test('defaults to ~/.cache/wechat-publisher and ~/.local/state/wechat-publisher', async () => {
    const fakeHome = makeTempRoot();
    vi.stubEnv('HOME', fakeHome);
    vi.spyOn(os, 'homedir').mockReturnValue(fakeHome);

    const { getCacheDir, getStateDir, getTempDir } = await loadRealConstants();

    const expectedCache = path.join(fakeHome, '.cache', 'wechat-publisher');
    const expectedState = path.join(fakeHome, '.local', 'state', 'wechat-publisher');

    expect(fs.existsSync(expectedCache)).toBe(false);
    expect(fs.existsSync(expectedState)).toBe(false);

    expect(getCacheDir()).toBe(expectedCache);
    expect(fs.existsSync(expectedCache)).toBe(true);
    expect(fs.existsSync(expectedState)).toBe(false);

    expect(getTempDir()).toBe(expectedCache);

    expect(getStateDir()).toBe(expectedState);
    expect(fs.existsSync(expectedState)).toBe(true);
  });

  test('respects XDG_CACHE_HOME and XDG_STATE_HOME when package overrides are unset', async () => {
    const sandbox = makeTempRoot();
    const xdgCache = path.join(sandbox, 'xdg-cache');
    const xdgState = path.join(sandbox, 'xdg-state');
    vi.stubEnv('XDG_CACHE_HOME', xdgCache);
    vi.stubEnv('XDG_STATE_HOME', xdgState);

    const { getCacheDir, getStateDir } = await loadRealConstants();

    expect(getCacheDir()).toBe(path.join(xdgCache, 'wechat-publisher'));
    expect(getStateDir()).toBe(path.join(xdgState, 'wechat-publisher'));
    expect(fs.existsSync(path.join(xdgCache, 'wechat-publisher'))).toBe(true);
    expect(fs.existsSync(path.join(xdgState, 'wechat-publisher'))).toBe(true);
  });

  test('prefers WECHAT_PUBLISHER_CACHE_DIR and WECHAT_PUBLISHER_STATE_DIR over XDG_*', async () => {
    const sandbox = makeTempRoot();
    const customCache = path.join(sandbox, 'custom-cache');
    const customState = path.join(sandbox, 'custom-state');
    vi.stubEnv('XDG_CACHE_HOME', path.join(sandbox, 'ignored-xdg-cache'));
    vi.stubEnv('XDG_STATE_HOME', path.join(sandbox, 'ignored-xdg-state'));
    vi.stubEnv('WECHAT_PUBLISHER_CACHE_DIR', customCache);
    vi.stubEnv('WECHAT_PUBLISHER_STATE_DIR', customState);

    const { getCacheDir, getStateDir } = await loadRealConstants();

    expect(getCacheDir()).toBe(customCache);
    expect(getStateDir()).toBe(customState);
    expect(fs.existsSync(customCache)).toBe(true);
    expect(fs.existsSync(customState)).toBe(true);
    expect(fs.existsSync(path.join(sandbox, 'ignored-xdg-cache'))).toBe(false);
    expect(fs.existsSync(path.join(sandbox, 'ignored-xdg-state'))).toBe(false);
  });

  test('creates cache and state directories with 0o700 mode on POSIX and lazily creates TEMP_PATHS subdirs', async () => {
    const sandbox = makeTempRoot();
    const customCache = path.join(sandbox, 'cache');
    const customState = path.join(sandbox, 'state');
    vi.stubEnv('WECHAT_PUBLISHER_CACHE_DIR', customCache);
    vi.stubEnv('WECHAT_PUBLISHER_STATE_DIR', customState);

    const { TEMP_PATHS } = await loadRealConstants();

    expect(fs.existsSync(customCache)).toBe(false);
    expect(fs.existsSync(customState)).toBe(false);

    expect(TEMP_PATHS.base).toBe(customState);
    expect(TEMP_PATHS.cacheFile).toBe(path.join(customState, 'wechat-cache.json'));
    expect(fs.existsSync(customState)).toBe(true);
    expect(fs.existsSync(TEMP_PATHS.cacheFile)).toBe(false);
    expect(fs.existsSync(customCache)).toBe(false);

    const subdirs = [
      ['mermaid', path.join(customCache, 'mermaid-cache')],
      ['formula', path.join(customCache, 'formula-cache')],
      ['remoteImage', path.join(customCache, 'remote-image-cache')],
      ['debug', path.join(customCache, 'debug')],
    ] as const;

    for (const [key, expectedPath] of subdirs) {
      expect(fs.existsSync(expectedPath)).toBe(false);
      expect(TEMP_PATHS[key]).toBe(expectedPath);
      expect(fs.existsSync(expectedPath)).toBe(true);
      if (process.platform !== 'win32') {
        expect(fs.statSync(expectedPath).mode & 0o777).toBe(0o700);
      }
    }

    if (process.platform !== 'win32') {
      expect(fs.statSync(customCache).mode & 0o777).toBe(0o700);
      expect(fs.statSync(customState).mode & 0o777).toBe(0o700);
    }
  });

  test('resolving all TEMP_PATHS getters never creates <cwd>/wechat-publisher', async () => {
    const sandbox = makeTempRoot();
    const callerRepo = path.join(sandbox, 'caller-blog');
    fs.mkdirSync(callerRepo, { recursive: true });
    vi.stubEnv('WECHAT_PUBLISHER_CACHE_DIR', path.join(sandbox, 'xdg-cache'));
    vi.stubEnv('WECHAT_PUBLISHER_STATE_DIR', path.join(sandbox, 'xdg-state'));
    vi.spyOn(process, 'cwd').mockReturnValue(callerRepo);

    const { TEMP_PATHS, getRepoRoot, getTempDir } = await loadRealConstants();

    expect(getRepoRoot()).toBe(callerRepo);
    expect(getTempDir()).toBe(path.join(sandbox, 'xdg-cache'));
    void TEMP_PATHS.base;
    void TEMP_PATHS.cacheFile;
    void TEMP_PATHS.mermaid;
    void TEMP_PATHS.formula;
    void TEMP_PATHS.remoteImage;
    void TEMP_PATHS.debug;

    expect(fs.existsSync(path.join(callerRepo, 'wechat-publisher'))).toBe(false);
    expect(fs.existsSync(path.join(callerRepo, '.temp'))).toBe(false);
  });

  test('ignores relative XDG_CACHE_HOME and XDG_STATE_HOME while keeping explicit overrides', async () => {
    const sandbox = makeTempRoot();
    const fakeHome = path.join(sandbox, 'home');
    const callerRepo = path.join(sandbox, 'caller-blog');
    fs.mkdirSync(fakeHome, { recursive: true });
    fs.mkdirSync(callerRepo, { recursive: true });
    vi.stubEnv('HOME', fakeHome);
    vi.spyOn(os, 'homedir').mockReturnValue(fakeHome);
    vi.spyOn(process, 'cwd').mockReturnValue(callerRepo);
    vi.stubEnv('XDG_CACHE_HOME', '.cache');
    vi.stubEnv('XDG_STATE_HOME', '.state');

    const { getCacheDir, getStateDir } = await loadRealConstants();

    const expectedDefaultCache = path.join(fakeHome, '.cache', 'wechat-publisher');
    const expectedDefaultState = path.join(fakeHome, '.local', 'state', 'wechat-publisher');

    expect(getCacheDir()).toBe(expectedDefaultCache);
    expect(getStateDir()).toBe(expectedDefaultState);
    expect(fs.existsSync(expectedDefaultCache)).toBe(true);
    expect(fs.existsSync(expectedDefaultState)).toBe(true);
    expect(fs.existsSync(path.join(callerRepo, '.cache'))).toBe(false);
    expect(fs.existsSync(path.join(callerRepo, '.state'))).toBe(false);

    const explicitCache = path.join(sandbox, 'explicit-cache');
    const explicitState = path.join(sandbox, 'explicit-state');
    vi.stubEnv('WECHAT_PUBLISHER_CACHE_DIR', explicitCache);
    vi.stubEnv('WECHAT_PUBLISHER_STATE_DIR', explicitState);

    expect(getCacheDir()).toBe(explicitCache);
    expect(getStateDir()).toBe(explicitState);
    expect(fs.existsSync(explicitCache)).toBe(true);
    expect(fs.existsSync(explicitState)).toBe(true);
  });
});

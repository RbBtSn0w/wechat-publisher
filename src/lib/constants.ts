import fs from 'fs';
import os from 'os';
import path from 'path';

function ensureDir(dir: string): string {
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(
      dir,
      process.platform !== 'win32' ? { recursive: true, mode: 0o700 } : { recursive: true },
    );
  }
  return dir;
}

function resolveXdgDir(overrideEnv: string, xdgEnv: string, defaultSegments: string[]): string {
  const override = process.env[overrideEnv]?.trim();
  if (override) {
    return path.resolve(override);
  }
  const xdgBase = process.env[xdgEnv]?.trim();
  if (xdgBase && path.isAbsolute(xdgBase)) {
    return path.resolve(xdgBase, 'wechat-publisher');
  }
  return path.join(os.homedir(), ...defaultSegments, 'wechat-publisher');
}

/**
 * Robustly find the repository root directory.
 */
export function getRepoRoot(): string {
  const cwd = process.cwd();
  if (cwd.endsWith('wechat-publisher')) {
    return path.dirname(cwd);
  }

  const subProjectPath = path.join(cwd, 'wechat-publisher');
  if (fs.existsSync(subProjectPath) && fs.statSync(subProjectPath).isDirectory()) {
    return cwd;
  }

  return cwd;
}

/**
 * Resolve and lazily create the XDG cache directory for ephemeral render caches and debug logs.
 */
export function getCacheDir(): string {
  return ensureDir(resolveXdgDir('WECHAT_PUBLISHER_CACHE_DIR', 'XDG_CACHE_HOME', ['.cache']));
}

/**
 * Resolve and lazily create the XDG state directory for persistent upload caches and draft state.
 */
export function getStateDir(): string {
  return ensureDir(
    resolveXdgDir('WECHAT_PUBLISHER_STATE_DIR', 'XDG_STATE_HOME', ['.local', 'state']),
  );
}

/**
 * Get the path to the unified cache directory.
 */
export function getTempDir(): string {
  return getCacheDir();
}

function ensureCacheSubdir(name: string): string {
  return ensureDir(path.join(getCacheDir(), name));
}

export const TEMP_PATHS = {
  get base() {
    return getStateDir();
  },
  get mermaid() {
    return ensureCacheSubdir('mermaid-cache');
  },
  get formula() {
    return ensureCacheSubdir('formula-cache');
  },
  get remoteImage() {
    return ensureCacheSubdir('remote-image-cache');
  },
  get debug() {
    return ensureCacheSubdir('debug');
  },
  get cacheFile() {
    return path.join(getStateDir(), 'wechat-cache.json');
  },
};

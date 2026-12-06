import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { loadConfig } from '../src/lib/config';

describe('loadConfig credential mismatch warnings', () => {
  const originalEnv = { ...process.env };
  let tempDir: string;
  let configPath: string;

  beforeEach(() => {
    delete process.env.WECHAT_APP_ID;
    delete process.env.WECHAT_APP_SECRET;
    delete process.env.APP_ID;
    delete process.env.APP_SECRET;

    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wechat-config-test-'));
    configPath = path.join(tempDir, '.wechat.yml');
    fs.writeFileSync(
      configPath,
      'appId: yml_appid\nappSecret: yml_secret\n',
      'utf8'
    );
  });

  afterEach(() => {
    process.env = { ...originalEnv };
    fs.rmSync(tempDir, { recursive: true, force: true });
    vi.restoreAllMocks();
  });

  it('warns naming APP_SECRET when APP_SECRET conflicts with config file', () => {
    delete process.env.WECHAT_APP_SECRET;
    process.env.APP_SECRET = 'env_secret';
    process.env.APP_ID = 'yml_appid';

    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const cfg = loadConfig(configPath);

    expect(cfg.appSecret).toBe('env_secret');
    expect(warnSpy).toHaveBeenCalledTimes(1);
    expect(warnSpy.mock.calls[0][0]).toContain('APP_SECRET from environment variable differs');
    expect(warnSpy.mock.calls[0][0]).not.toContain('WECHAT_APP_SECRET');
  });

  it('warns naming WECHAT_APP_SECRET when WECHAT_APP_SECRET conflicts with config file', () => {
    process.env.WECHAT_APP_SECRET = 'env_wechat_secret';
    delete process.env.APP_SECRET;
    process.env.WECHAT_APP_ID = 'yml_appid';

    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const cfg = loadConfig(configPath);

    expect(cfg.appSecret).toBe('env_wechat_secret');
    expect(warnSpy).toHaveBeenCalledTimes(1);
    expect(warnSpy.mock.calls[0][0]).toContain('WECHAT_APP_SECRET from environment variable differs');
  });
});

describe('loadConfig shadow, deprecation, and credential source diagnostics', () => {
  const originalEnv = { ...process.env };
  const originalCwd = process.cwd();
  let tempDir: string;

  beforeEach(() => {
    delete process.env.WECHAT_APP_ID;
    delete process.env.WECHAT_APP_SECRET;
    delete process.env.APP_ID;
    delete process.env.APP_SECRET;
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wechat-config-diag-'));
    process.chdir(tempDir);
  });

  afterEach(() => {
    process.chdir(originalCwd);
    process.env = { ...originalEnv };
    fs.rmSync(tempDir, { recursive: true, force: true });
    vi.restoreAllMocks();
  });

  it('warns on stderr when default wechat.config.yml shadows legacy .wechat.yml', () => {
    fs.writeFileSync(path.join(tempDir, 'wechat.config.yml'), 'postsDir: modern_posts\n', 'utf8');
    fs.writeFileSync(path.join(tempDir, '.wechat.yml'), 'postsDir: legacy_posts\n', 'utf8');
    fs.mkdirSync(path.join(tempDir, 'wechat-publisher'), { recursive: true });
    fs.writeFileSync(path.join(tempDir, 'wechat-publisher', '.wechat.yml'), 'postsDir: sub_posts\n', 'utf8');
    fs.writeFileSync(path.join(tempDir, '.env'), 'WECHAT_APP_ID=env_id\nWECHAT_APP_SECRET=env_secret\n', 'utf8');

    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    const stdoutSpy = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);

    const cfg = loadConfig();

    expect(cfg.postsDir).toBe('modern_posts');
    expect(logSpy).not.toHaveBeenCalled();
    expect(stdoutSpy).not.toHaveBeenCalled();
    expect(warnSpy).toHaveBeenCalledTimes(2);
    expect(warnSpy.mock.calls[0][0]).toContain('.wechat.yml');
    expect(warnSpy.mock.calls[0][0]).toContain('wechat.config.yml');
    expect(warnSpy.mock.calls[1][0]).toContain('wechat-publisher/.wechat.yml');
  });

  it('emits a deprecation warning when falling back to legacy .wechat.yml', () => {
    fs.writeFileSync(
      path.join(tempDir, '.wechat.yml'),
      'appId: legacy_id\nappSecret: legacy_secret_val\npostsDir: legacy_posts\n',
      'utf8'
    );

    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const cfg = loadConfig();

    expect(cfg.postsDir).toBe('legacy_posts');
    expect(cfg.credentialSource).toEqual({
      appId: 'config:.wechat.yml',
      appSecret: 'config:.wechat.yml',
    });
    expect(warnSpy).toHaveBeenCalledTimes(1);
    const msg = String(warnSpy.mock.calls[0][0]);
    expect(msg).toMatch(/deprecat/i);
    expect(msg).toContain('.wechat.yml');
    expect(msg).toContain('wechat.config.yml');
    expect(msg).toContain('.env');
    expect(msg).not.toContain('legacy_secret_val');
    expect(msg).not.toContain('legacy_id');
  });

  it('emits a deprecation warning when falling back to wechat-publisher/.wechat.yml', () => {
    fs.mkdirSync(path.join(tempDir, 'wechat-publisher'), { recursive: true });
    fs.writeFileSync(
      path.join(tempDir, 'wechat-publisher', '.wechat.yml'),
      'appId: sub_id\nappSecret: sub_secret_val\n',
      'utf8'
    );

    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const cfg = loadConfig();

    expect(cfg.credentialSource).toEqual({
      appId: 'config:wechat-publisher/.wechat.yml',
      appSecret: 'config:wechat-publisher/.wechat.yml',
    });
    expect(warnSpy).toHaveBeenCalledTimes(1);
    const msg = String(warnSpy.mock.calls[0][0]);
    expect(msg).toContain('wechat-publisher/.wechat.yml');
    expect(msg).toContain('wechat.config.yml');
    expect(msg).not.toContain('sub_secret_val');
  });

  it('records .env credentialSource without mutating process.env', () => {
    fs.writeFileSync(path.join(tempDir, 'wechat.config.yml'), 'postsDir: _posts\n', 'utf8');
    fs.writeFileSync(
      path.join(tempDir, '.env'),
      'WECHAT_APP_ID=dotenv_id_value\nWECHAT_APP_SECRET=dotenv_secret_value\n',
      'utf8'
    );

    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const cfg = loadConfig();

    expect(cfg.appId).toBe('dotenv_id_value');
    expect(cfg.appSecret).toBe('dotenv_secret_value');
    expect(cfg.credentialSource).toEqual({
      appId: '.env:WECHAT_APP_ID',
      appSecret: '.env:WECHAT_APP_SECRET',
    });
    expect(process.env.WECHAT_APP_ID).toBeUndefined();
    expect(process.env.WECHAT_APP_SECRET).toBeUndefined();
    expect(warnSpy).not.toHaveBeenCalled();
  });

  it('warns when inherited process.env overrides .env without leaking any secret value', () => {
    const shellId = 'shell_appid_never_log_me';
    const shellSecret = 'shell_secret_never_log_me';
    const dotenvId = 'dotenv_appid_never_log_me';
    const dotenvSecret = 'dotenv_secret_never_log_me';

    fs.writeFileSync(path.join(tempDir, 'wechat.config.yml'), 'postsDir: _posts\n', 'utf8');
    fs.writeFileSync(
      path.join(tempDir, '.env'),
      `WECHAT_APP_ID=${dotenvId}\nWECHAT_APP_SECRET=${dotenvSecret}\n`,
      'utf8'
    );
    process.env.WECHAT_APP_ID = shellId;
    process.env.WECHAT_APP_SECRET = shellSecret;

    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const cfg = loadConfig();

    expect(cfg.appId).toBe(shellId);
    expect(cfg.appSecret).toBe(shellSecret);
    expect(cfg.credentialSource).toEqual({
      appId: 'process.env:WECHAT_APP_ID',
      appSecret: 'process.env:WECHAT_APP_SECRET',
    });
    expect(warnSpy).toHaveBeenCalledTimes(2);

    const allWarnings = warnSpy.mock.calls.map((c) => String(c[0])).join('\n');
    expect(allWarnings).toContain('WECHAT_APP_SECRET');
    expect(allWarnings).toContain('WECHAT_APP_ID');
    expect(allWarnings).toContain('.env');
    expect(allWarnings).not.toContain(shellId);
    expect(allWarnings).not.toContain(shellSecret);
    expect(allWarnings).not.toContain(dotenvId);
    expect(allWarnings).not.toContain(dotenvSecret);
  });

  it('records config:wechat.config.yml when credentials are defined in wechat.config.yml', () => {
    fs.writeFileSync(
      path.join(tempDir, 'wechat.config.yml'),
      'appId: cfg_id\nappSecret: cfg_secret\n',
      'utf8'
    );

    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const cfg = loadConfig();

    expect(cfg.credentialSource).toEqual({
      appId: 'config:wechat.config.yml',
      appSecret: 'config:wechat.config.yml',
    });
    expect(warnSpy).not.toHaveBeenCalled();
  });
});

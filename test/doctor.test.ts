import fs from 'fs';
import http from 'http';
import os from 'os';
import path from 'path';
import axios from 'axios';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { WeChatAPIClient } from '../src/lib/api-client';
import { WeChatRejectedError } from '../src/lib/write-outcome';
import {
  defaultFetchEgressIp,
  doctorCommand,
  EGRESS_IP_ENDPOINTS,
  isNodeVersionSupported,
  runDoctor,
  WECHAT_IP_WHITELIST_URL,
} from '../src/commands/doctor';

describe('isNodeVersionSupported', () => {
  it('accepts >= 22.14.0 and rejects older versions', () => {
    expect(isNodeVersionSupported('22.14.0')).toBe(true);
    expect(isNodeVersionSupported('v22.14.1')).toBe(true);
    expect(isNodeVersionSupported('23.0.0')).toBe(true);
    expect(isNodeVersionSupported('25.8.2')).toBe(true);
    expect(isNodeVersionSupported('22.13.9')).toBe(false);
    expect(isNodeVersionSupported('20.19.0')).toBe(false);
    expect(isNodeVersionSupported('invalid')).toBe(false);
  });
});

describe('runDoctor & doctorCommand', () => {
  const originalEnv = { ...process.env };
  const originalCwd = process.cwd();
  const servers: http.Server[] = [];
  let tempDir: string;
  let cacheDir: string;
  let stateDir: string;

  beforeEach(() => {
    delete process.env.WECHAT_APP_ID;
    delete process.env.WECHAT_APP_SECRET;
    delete process.env.APP_ID;
    delete process.env.APP_SECRET;
    delete process.env.HTTP_PROXY;
    delete process.env.HTTPS_PROXY;
    delete process.env.http_proxy;
    delete process.env.https_proxy;

    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wechat-doctor-test-'));
    cacheDir = path.join(tempDir, 'cache');
    stateDir = path.join(tempDir, 'state');
    fs.mkdirSync(cacheDir, { recursive: true });
    fs.mkdirSync(stateDir, { recursive: true });
    process.env.WECHAT_PUBLISHER_CACHE_DIR = cacheDir;
    process.env.WECHAT_PUBLISHER_STATE_DIR = stateDir;
    process.chdir(tempDir);
    process.exitCode = 0;
  });

  afterEach(() => {
    for (const server of servers.splice(0)) {
      server.close();
    }
    process.chdir(originalCwd);
    process.env = { ...originalEnv };
    process.exitCode = 0;
    fs.rmSync(tempDir, { recursive: true, force: true });
    vi.restoreAllMocks();
  });

  async function startWeChatMockServer(handler: http.RequestListener): Promise<string> {
    const server = http.createServer(handler);
    servers.push(server);
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', resolve);
    });
    const address = server.address();
    if (!address || typeof address === 'string') {
      throw new Error('Failed to bind mock server');
    }
    return `http://127.0.0.1:${address.port}`;
  }

  it('reports local preview ready with exit 0 when credentials are absent', async () => {
    const report = await runDoctor(
      {},
      {
        fetchEgressIp: async () => '203.0.113.10',
        probeKroki: async () => {},
      },
    );

    expect(report.ok).toBe(true);
    expect(report.mode).toBe('local_only');
    expect(report.summary).toBe('Local preview ready; WeChat sync credentials not configured');

    const wechatCheck = report.checks.find(c => c.id === 'wechat_token');
    expect(wechatCheck?.status).toBe('skip');
    expect(wechatCheck?.summary).toContain('Local preview ready; WeChat sync credentials not configured');

    const egressCheck = report.checks.find(c => c.id === 'egress_ip');
    expect(egressCheck?.status).toBe('pass');
    expect(egressCheck?.summary).toContain('203.0.113.10');
    expect(egressCheck?.summary).toContain(WECHAT_IP_WHITELIST_URL);

    const krokiCheck = report.checks.find(c => c.id === 'kroki');
    expect(krokiCheck?.status).toBe('pass');
  });

  it('skips all network probes when --offline is passed', async () => {
    process.env.WECHAT_APP_ID = 'wx-offline-id';
    process.env.WECHAT_APP_SECRET = 'wx-offline-secret';

    const fetchEgressIp = vi.fn(async () => '203.0.113.10');
    const checkWeChatToken = vi.fn(async () => {});
    const probeKroki = vi.fn(async () => {});

    const report = await runDoctor(
      { offline: true },
      { fetchEgressIp, checkWeChatToken, probeKroki },
    );

    expect(report.ok).toBe(true);
    expect(report.mode).toBe('offline');
    expect(fetchEgressIp).not.toHaveBeenCalled();
    expect(checkWeChatToken).not.toHaveBeenCalled();
    expect(probeKroki).not.toHaveBeenCalled();

    expect(report.checks.find(c => c.id === 'egress_ip')?.status).toBe('skip');
    expect(report.checks.find(c => c.id === 'wechat_token')?.status).toBe('skip');
    expect(report.checks.find(c => c.id === 'kroki')?.status).toBe('skip');
  });

  it('fails when Node.js version is below 22.14.0', async () => {
    const report = await runDoctor(
      { offline: true },
      { nodeVersion: '20.19.0' },
    );

    expect(report.ok).toBe(false);
    const nodeCheck = report.checks.find(c => c.id === 'node');
    expect(nodeCheck?.status).toBe('fail');
    expect(nodeCheck?.summary).toContain('20.19.0');
  });

  it('warns on .env vs process.env shadowing without leaking secret values', async () => {
    fs.writeFileSync(
      path.join(tempDir, '.env'),
      'WECHAT_APP_ID=file-app-id\nWECHAT_APP_SECRET=file-super-secret\n',
    );
    process.env.WECHAT_APP_ID = 'file-app-id';
    process.env.WECHAT_APP_SECRET = 'shell-super-secret';

    const report = await runDoctor({ offline: true });

    expect(report.ok).toBe(true);
    const shadowCheck = report.checks.find(c => c.id === 'env_shadowing');
    expect(shadowCheck?.status).toBe('warn');
    expect(shadowCheck?.summary).toContain('WECHAT_APP_SECRET');
    expect(shadowCheck?.hint).toContain('unset WECHAT_APP_SECRET');
    expect(JSON.stringify(report)).not.toContain('file-super-secret');
    expect(JSON.stringify(report)).not.toContain('shell-super-secret');
  });

  it('detects legacy APP_ID and APP_SECRET shadowing matching config precedence', async () => {
    fs.writeFileSync(
      path.join(tempDir, '.env'),
      'APP_ID=file-legacy-id\nAPP_SECRET=file-legacy-secret\n',
    );
    process.env.APP_ID = 'shell-legacy-id';
    process.env.APP_SECRET = 'shell-legacy-secret';

    const report = await runDoctor({ offline: true });

    expect(report.ok).toBe(true);
    const shadowCheck = report.checks.find(c => c.id === 'env_shadowing');
    expect(shadowCheck?.status).toBe('warn');
    expect(shadowCheck?.summary).toContain('APP_ID');
    expect(shadowCheck?.summary).toContain('APP_SECRET');
    expect(shadowCheck?.hint).toContain('unset APP_ID');
    expect(shadowCheck?.hint).toContain('unset APP_SECRET');
    expect(JSON.stringify(report)).not.toContain('file-legacy-secret');
    expect(JSON.stringify(report)).not.toContain('shell-legacy-secret');
  });

  it('reports unreadable .env files as failing checks while preserving JSON output', async () => {
    const dotEnvPath = path.join(tempDir, '.env');
    fs.writeFileSync(dotEnvPath, 'WECHAT_APP_ID=wx-id\n');
    const origReadFileSync = fs.readFileSync;
    vi.spyOn(fs, 'readFileSync').mockImplementation((target, ...args) => {
      const targetStr = String(target);
      if (targetStr === dotEnvPath || targetStr === fs.realpathSync(dotEnvPath)) {
        const err = new Error('EACCES: permission denied') as NodeJS.ErrnoException;
        err.code = 'EACCES';
        throw err;
      }
      return origReadFileSync.call(fs, target, ...(args as [never]));
    });

    const chunks: string[] = [];
    vi.spyOn(process.stdout, 'write').mockImplementation((chunk: string | Uint8Array) => {
      chunks.push(typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8'));
      return true;
    });

    await doctorCommand({ json: true, offline: true });

    const parsed = JSON.parse(chunks.join(''));
    expect(parsed.schemaVersion).toBe(1);
    expect(parsed.ok).toBe(false);
    expect(process.exitCode).toBe(1);
    const shadowCheck = parsed.checks.find((c: { id: string }) => c.id === 'env_shadowing');
    expect(shadowCheck?.status).toBe('fail');
    expect(shadowCheck?.summary).toContain('EACCES');
    expect(parsed.checks.find((c: { id: string }) => c.id === 'node')?.status).toBe('pass');
    expect(parsed.checks.find((c: { id: string }) => c.id === 'xdg_dirs')?.status).toBe('pass');
  });

  it('skips live /cgi-bin/token probe by default and discloses token invalidation', async () => {
    process.env.WECHAT_APP_ID = 'wx-test-id';
    process.env.WECHAT_APP_SECRET = 'wx-test-secret';

    const checkWeChatToken = vi.fn(async () => {});
    const report = await runDoctor(
      {},
      {
        fetchEgressIp: async () => '198.51.100.2',
        probeKroki: async () => {},
        checkWeChatToken,
      },
    );

    expect(report.ok).toBe(true);
    expect(report.mode).toBe('local_only');
    expect(checkWeChatToken).not.toHaveBeenCalled();
    const wechatCheck = report.checks.find(c => c.id === 'wechat_token');
    expect(wechatCheck?.status).toBe('skip');
    expect(wechatCheck?.summary).toContain('--check-token');
    expect(wechatCheck?.summary).toContain('invalidates previously issued tokens');
  });

  it('rejects non-HTTPS baseUrl before sending WeChat credentials with --check-token', async () => {
    const baseUrl = await startWeChatMockServer((_req, res) => {
      res.statusCode = 500;
      res.end('should not be called');
    });
    const configPath = path.join(tempDir, 'http-config.yml');
    fs.writeFileSync(configPath, `baseUrl: ${baseUrl}\n`);
    process.env.WECHAT_APP_ID = 'wx-test-id';
    process.env.WECHAT_APP_SECRET = 'wx-test-secret';

    const checkWeChatToken = vi.fn(async () => {});
    const report = await runDoctor(
      { config: configPath, checkToken: true },
      {
        fetchEgressIp: async () => '198.51.100.2',
        probeKroki: async () => {},
        checkWeChatToken,
      },
    );

    expect(report.ok).toBe(false);
    expect(checkWeChatToken).not.toHaveBeenCalled();
    const wechatCheck = report.checks.find(c => c.id === 'wechat_token');
    expect(wechatCheck?.status).toBe('fail');
    expect(wechatCheck?.summary).toContain('non-HTTPS baseUrl');
  });

  it('fails when XDG cache or state directory is not writable', async () => {
    const report = await runDoctor(
      { offline: true },
      {
        getCacheDir: () => {
          throw new Error('EACCES: permission denied');
        },
      },
    );

    expect(report.ok).toBe(false);
    const xdgCheck = report.checks.find(c => c.id === 'xdg_dirs');
    expect(xdgCheck?.status).toBe('fail');
    expect(xdgCheck?.summary).toContain('EACCES');
  });

  it('performs opt-in live WeChat token check over HTTPS and surfaces 40164 / 40125 hints', async () => {
    const configPath = path.join(tempDir, 'wechat.config.yml');
    fs.writeFileSync(configPath, 'baseUrl: https://api.weixin.qq.com\n');
    process.env.WECHAT_APP_ID = 'wx-test-id';
    process.env.WECHAT_APP_SECRET = 'wx-test-secret';

    const tokenSpy = vi.spyOn(WeChatAPIClient.prototype, 'getAccessToken');

    // 1. Success
    tokenSpy.mockResolvedValueOnce('mock-token');
    const okReport = await runDoctor(
      { config: configPath, checkToken: true },
      {
        fetchEgressIp: async () => '198.51.100.2',
        probeKroki: async () => {},
      },
    );
    expect(okReport.ok).toBe(true);
    expect(okReport.mode).toBe('full');
    expect(okReport.checks.find(c => c.id === 'wechat_token')?.status).toBe('pass');
    expect(tokenSpy).toHaveBeenCalledTimes(1);

    // 2. 40164 IP whitelist error with rejectedIp
    tokenSpy.mockRejectedValueOnce(new WeChatRejectedError('Get access token', 40164, { rejectedIp: '203.0.113.10' }));
    const ipReport = await runDoctor(
      { config: configPath, checkToken: true },
      {
        fetchEgressIp: async () => '198.51.100.2',
        probeKroki: async () => {},
      },
    );
    expect(ipReport.ok).toBe(false);
    const ipTokenCheck = ipReport.checks.find(c => c.id === 'wechat_token');
    expect(ipTokenCheck?.status).toBe('fail');
    expect(ipTokenCheck?.details?.errcode).toBe(40164);
    expect(ipTokenCheck?.details?.rejectedIp).toBe('203.0.113.10');
    expect(ipTokenCheck?.summary).toContain('40164');
    expect(ipTokenCheck?.hint).toContain('203.0.113.10');
    expect(ipTokenCheck?.hint).toContain('设置与开发 → 基本配置 → IP白名单');
    expect(ipTokenCheck?.hint).toContain(WECHAT_IP_WHITELIST_URL);

    // 3. 40125 invalid AppSecret error
    tokenSpy.mockRejectedValueOnce(new WeChatRejectedError('Get access token', 40125));
    const secretReport = await runDoctor(
      { config: configPath, checkToken: true },
      {
        fetchEgressIp: async () => '198.51.100.2',
        probeKroki: async () => {},
      },
    );
    expect(secretReport.ok).toBe(false);
    const secretTokenCheck = secretReport.checks.find(c => c.id === 'wechat_token');
    expect(secretTokenCheck?.status).toBe('fail');
    expect(secretTokenCheck?.details?.errcode).toBe(40125);
    expect(secretTokenCheck?.summary).toContain('40125');
    expect(secretTokenCheck?.hint).toContain('unset WECHAT_APP_SECRET');
    expect(JSON.stringify(secretReport)).not.toContain('wx-test-secret');
  });

  it('falls back across egress IP endpoints on network errors and invalid IP payloads', async () => {
    const getSpy = vi.spyOn(axios, 'get');
    getSpy
      .mockRejectedValueOnce(new Error('TLS disconnect'))
      .mockResolvedValueOnce({ data: '<html>error page</html>' })
      .mockResolvedValueOnce({ data: { ip: '203.0.113.42' } });

    const ip = await defaultFetchEgressIp([
      'https://primary.example',
      'https://html.example',
      'https://fallback.example',
    ]);
    expect(ip).toBe('203.0.113.42');
    expect(getSpy).toHaveBeenCalledTimes(3);

    expect(EGRESS_IP_ENDPOINTS.length).toBeGreaterThanOrEqual(2);
    expect(EGRESS_IP_ENDPOINTS).toContain('https://api.ipify.org?format=json');
  });

  it('warns on proxy environment variables during egress IP check without leaking proxy values', async () => {
    const report = await runDoctor(
      {},
      {
        env: { HTTPS_PROXY: 'http://user:supersecret@127.0.0.1:7890' },
        fetchEgressIp: async () => '203.0.113.10',
        probeKroki: async () => {},
      },
    );

    const egressCheck = report.checks.find(c => c.id === 'egress_ip');
    expect(egressCheck?.status).toBe('pass');
    expect(egressCheck?.details?.proxyEnvVars).toEqual(['HTTPS_PROXY']);
    expect(egressCheck?.hint).toContain('HTTPS_PROXY');
    expect(egressCheck?.hint).toContain('40164');
    expect(JSON.stringify(report)).not.toContain('supersecret');
    expect(JSON.stringify(report)).not.toContain('127.0.0.1:7890');
  });

  it('treats unreachable egress IP and Kroki as warnings rather than hard failures', async () => {
    vi.spyOn(axios, 'get').mockRejectedValue(new Error('Network timeout'));

    const report = await runDoctor({});

    expect(report.ok).toBe(true);
    expect(report.checks.find(c => c.id === 'egress_ip')?.status).toBe('warn');
    expect(report.checks.find(c => c.id === 'kroki')?.status).toBe('warn');
  });

  it('outputs valid JSON with doctorCommand --json and sets exitCode 1 on failure', async () => {
    const chunks: string[] = [];
    vi.spyOn(process.stdout, 'write').mockImplementation((chunk: string | Uint8Array) => {
      chunks.push(typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8'));
      return true;
    });

    await doctorCommand({ json: true, offline: true });

    const parsed = JSON.parse(chunks.join(''));
    expect(parsed.schemaVersion).toBe(1);
    expect(parsed.ok).toBe(true);
    expect(parsed.mode).toBe('offline');
    expect(process.exitCode).toBe(0);

    // Now force a hard failure via invalid config YAML
    const badConfig = path.join(tempDir, 'bad.yml');
    fs.writeFileSync(badConfig, ':\n  - : [invalid');
    chunks.length = 0;

    await doctorCommand({ json: true, offline: true, config: badConfig });
    const failedParsed = JSON.parse(chunks.join(''));
    expect(failedParsed.ok).toBe(false);
    expect(process.exitCode).toBe(1);
  });

  it('sanitizes YAML parse errors so secrets never leak in JSON or text output', async () => {
    const secretValue = 'synthetic-secret-xyz';
    const dupConfig = path.join(tempDir, 'dup-secret.yml');
    fs.writeFileSync(
      dupConfig,
      `appId: wx-123\nappSecret: ${secretValue}\nappSecret: duplicate-${secretValue}\n`,
    );

    const jsonChunks: string[] = [];
    vi.spyOn(process.stdout, 'write').mockImplementation((chunk: string | Uint8Array) => {
      jsonChunks.push(typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8'));
      return true;
    });
    const textLogs: string[] = [];
    vi.spyOn(console, 'log').mockImplementation((...args: unknown[]) => {
      textLogs.push(args.map(String).join(' '));
    });

    await doctorCommand({ json: true, offline: true, config: dupConfig });
    const jsonOutput = jsonChunks.join('');
    const jsonReport = JSON.parse(jsonOutput);
    expect(jsonReport.ok).toBe(false);
    expect(jsonOutput).not.toContain(secretValue);
    const tokenCheck = jsonReport.checks.find((c: { id: string }) => c.id === 'wechat_token');
    expect(tokenCheck?.summary).toMatch(/Failed to parse configuration YAML/);
    expect(tokenCheck?.summary).toMatch(/line \d+/);

    await doctorCommand({ json: false, offline: true, config: dupConfig });
    const textOutput = textLogs.join('\n');
    expect(textOutput).not.toContain(secretValue);
    expect(textOutput).toMatch(/Failed to parse configuration YAML/);
  });
});

import fs from 'fs';
import http from 'http';
import os from 'os';
import path from 'path';
import axios from 'axios';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  doctorCommand,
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

  it('performs read-only WeChat token check and surfaces 40164 / 40125 hints', async () => {
    const seenPaths: string[] = [];
    let mode: 'ok' | '40164' | '40125' = 'ok';
    const baseUrl = await startWeChatMockServer((req, res) => {
      seenPaths.push(`${req.method} ${req.url}`);
      res.setHeader('content-type', 'application/json');
      if (mode === 'ok') {
        res.end(JSON.stringify({ access_token: 'mock-token', expires_in: 7200 }));
      } else if (mode === '40164') {
        res.end(JSON.stringify({ errcode: 40164, errmsg: 'invalid ip' }));
      } else {
        res.end(JSON.stringify({ errcode: 40125, errmsg: 'invalid appsecret' }));
      }
    });

    const configPath = path.join(tempDir, 'wechat.config.yml');
    fs.writeFileSync(configPath, `baseUrl: ${baseUrl}\n`);
    process.env.WECHAT_APP_ID = 'wx-test-id';
    process.env.WECHAT_APP_SECRET = 'wx-test-secret';

    // 1. Success
    const okReport = await runDoctor(
      { config: configPath },
      {
        fetchEgressIp: async () => '198.51.100.2',
        probeKroki: async () => {},
      },
    );
    expect(okReport.ok).toBe(true);
    expect(okReport.mode).toBe('full');
    expect(okReport.checks.find(c => c.id === 'wechat_token')?.status).toBe('pass');
    expect(seenPaths).toHaveLength(1);
    expect(seenPaths[0]).toMatch(/^GET \/cgi-bin\/token\?/);

    // 2. 40164 IP whitelist error
    mode = '40164';
    const ipReport = await runDoctor(
      { config: configPath },
      {
        fetchEgressIp: async () => '198.51.100.2',
        probeKroki: async () => {},
      },
    );
    expect(ipReport.ok).toBe(false);
    const ipTokenCheck = ipReport.checks.find(c => c.id === 'wechat_token');
    expect(ipTokenCheck?.status).toBe('fail');
    expect(ipTokenCheck?.summary).toContain('40164');
    expect(ipTokenCheck?.hint).toContain(WECHAT_IP_WHITELIST_URL);

    // 3. 40125 invalid AppSecret error
    mode = '40125';
    const secretReport = await runDoctor(
      { config: configPath },
      {
        fetchEgressIp: async () => '198.51.100.2',
        probeKroki: async () => {},
      },
    );
    expect(secretReport.ok).toBe(false);
    const secretTokenCheck = secretReport.checks.find(c => c.id === 'wechat_token');
    expect(secretTokenCheck?.status).toBe('fail');
    expect(secretTokenCheck?.summary).toContain('40125');
    expect(secretTokenCheck?.hint).toContain('unset WECHAT_APP_SECRET');
    expect(JSON.stringify(secretReport)).not.toContain('wx-test-secret');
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
});

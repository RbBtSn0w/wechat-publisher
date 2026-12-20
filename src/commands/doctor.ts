import fs from 'fs';
import path from 'path';
import axios from 'axios';
import dotenv from 'dotenv';
import { loadConfig } from '../lib/config';
import { getCacheDir, getStateDir } from '../lib/constants';
import { WeChatAPIClient } from '../lib/api-client';
import { formatErrorWithHints } from '../lib/error-hints';
import { WeChatRejectedError } from '../lib/write-outcome';
import { AppConfig } from '../types';

export const REQUIRED_NODE_VERSION = '22.14.0';
export const WECHAT_IP_WHITELIST_URL = 'https://mp.weixin.qq.com/';
export const KROKI_HEALTH_URL = 'https://kroki.io/health';
export const EGRESS_IP_URL = 'https://api.ipify.org?format=json';

export type DoctorCheckStatus = 'pass' | 'warn' | 'fail' | 'skip';

export interface DoctorCheckResult {
  id: 'node' | 'env_shadowing' | 'xdg_dirs' | 'egress_ip' | 'wechat_token' | 'kroki';
  name: string;
  status: DoctorCheckStatus;
  summary: string;
  details?: Record<string, unknown>;
  hint?: string;
}

export interface DoctorReport {
  schemaVersion: 1;
  ok: boolean;
  mode: 'local_only' | 'full' | 'offline';
  summary: string;
  checks: DoctorCheckResult[];
}

export interface DoctorCommandOptions {
  config?: string;
  json?: boolean;
  offline?: boolean;
}

export interface DoctorDependencies {
  nodeVersion?: string;
  cwd?: string;
  env?: NodeJS.ProcessEnv;
  getCacheDir?: () => string;
  getStateDir?: () => string;
  fetchEgressIp?: () => Promise<string>;
  checkWeChatToken?: (config: AppConfig) => Promise<void>;
  probeKroki?: () => Promise<void>;
}

function parseSemverTuple(version: string): [number, number, number] | null {
  const match = version.trim().match(/^v?(\d+)\.(\d+)\.(\d+)/);
  if (!match) return null;
  return [Number(match[1]), Number(match[2]), Number(match[3])];
}

export function isNodeVersionSupported(version: string, minimum = REQUIRED_NODE_VERSION): boolean {
  const current = parseSemverTuple(version);
  const required = parseSemverTuple(minimum);
  if (!current || !required) return false;
  for (let i = 0; i < 3; i += 1) {
    if (current[i] > required[i]) return true;
    if (current[i] < required[i]) return false;
  }
  return true;
}

function extractHintBlock(message: string): string | undefined {
  const formatted = formatErrorWithHints(message);
  const firstLine = `\n❌ Error: ${message}`;
  if (formatted === firstLine) return undefined;
  return formatted.slice(firstLine.length).trim();
}

function verifyDirWritable(dirPath: string): void {
  const probePath = path.join(dirPath, `.doctor-write-probe-${process.pid}-${Date.now()}`);
  fs.writeFileSync(probePath, '');
  fs.unlinkSync(probePath);
}

function loadConfigQuietly(configPath?: string): AppConfig {
  const originalWarn = console.warn;
  console.warn = () => {};
  try {
    return loadConfig(configPath, { requireCredentials: false });
  } finally {
    console.warn = originalWarn;
  }
}

async function defaultFetchEgressIp(): Promise<string> {
  const response = await axios.get<{ ip?: unknown } | string>(EGRESS_IP_URL, {
    timeout: 3000,
  });
  const data = response.data;
  if (typeof data === 'object' && data !== null && typeof data.ip === 'string' && data.ip.trim()) {
    return data.ip.trim();
  }
  if (typeof data === 'string' && data.trim()) {
    return data.trim();
  }
  throw new Error('Empty IP response');
}

async function defaultCheckWeChatToken(config: AppConfig): Promise<void> {
  const client = new WeChatAPIClient({
    ...config,
    maxRetries: 0,
    requestTimeoutMs: config.requestTimeoutMs ?? 5000,
  });
  await client.getAccessToken();
}

async function defaultProbeKroki(): Promise<void> {
  const response = await axios.get(KROKI_HEALTH_URL, {
    timeout: 5000,
  });
  if (response.status < 200 || response.status >= 300) {
    throw new Error(`HTTP ${response.status}`);
  }
}

export async function runDoctor(
  options: DoctorCommandOptions = {},
  deps: DoctorDependencies = {},
): Promise<DoctorReport> {
  const nodeVersion = deps.nodeVersion ?? process.versions.node;
  const cwd = deps.cwd ?? process.cwd();
  const env = deps.env ?? process.env;
  const resolveCacheDir = deps.getCacheDir ?? getCacheDir;
  const resolveStateDir = deps.getStateDir ?? getStateDir;
  const fetchEgressIp = deps.fetchEgressIp ?? defaultFetchEgressIp;
  const checkWeChatToken = deps.checkWeChatToken ?? defaultCheckWeChatToken;
  const probeKroki = deps.probeKroki ?? defaultProbeKroki;
  const offline = Boolean(options.offline);

  const checks: DoctorCheckResult[] = [];

  // a) Node.js version >= 22.14.0
  const nodeOk = isNodeVersionSupported(nodeVersion, REQUIRED_NODE_VERSION);
  checks.push({
    id: 'node',
    name: 'Node.js runtime',
    status: nodeOk ? 'pass' : 'fail',
    summary: nodeOk
      ? `Node.js v${nodeVersion.replace(/^v/, '')} satisfies >=${REQUIRED_NODE_VERSION}`
      : `Node.js v${nodeVersion.replace(/^v/, '')} is below required >=${REQUIRED_NODE_VERSION}`,
    details: { current: nodeVersion.replace(/^v/, ''), required: REQUIRED_NODE_VERSION },
    ...(nodeOk ? {} : { hint: `Upgrade Node.js to >=${REQUIRED_NODE_VERSION} (e.g. via nvm).` }),
  });

  // b) .env vs process.env shadowing for WECHAT_APP_ID / WECHAT_APP_SECRET
  const dotEnvPath = path.resolve(cwd, '.env');
  const dotEnvExists = fs.existsSync(dotEnvPath) && fs.statSync(dotEnvPath).isFile();
  const dotEnvValues = dotEnvExists ? dotenv.parse(fs.readFileSync(dotEnvPath, 'utf8')) : {};
  const shadowedKeys: string[] = [];
  for (const key of ['WECHAT_APP_ID', 'WECHAT_APP_SECRET'] as const) {
    const shellVal = env[key];
    const fileVal = dotEnvValues[key];
    if (shellVal && fileVal && shellVal !== fileVal) {
      shadowedKeys.push(key);
    }
  }
  if (shadowedKeys.length > 0) {
    checks.push({
      id: 'env_shadowing',
      name: 'Credential env shadowing',
      status: 'warn',
      summary: `Shell environment overrides .env for: ${shadowedKeys.join(', ')}`,
      details: { dotEnvPath, shadowedKeys },
      hint: `If you recently updated .env, run: ${shadowedKeys.map(k => `unset ${k}`).join(' && ')}`,
    });
  } else {
    checks.push({
      id: 'env_shadowing',
      name: 'Credential env shadowing',
      status: 'pass',
      summary: dotEnvExists
        ? 'No .env credential shadowing detected'
        : 'No .env file present; no credential shadowing',
      details: { dotEnvExists },
    });
  }

  // c) XDG cache/state directory writability
  let cacheDir: string | undefined;
  let stateDir: string | undefined;
  try {
    cacheDir = resolveCacheDir();
    stateDir = resolveStateDir();
    verifyDirWritable(cacheDir);
    verifyDirWritable(stateDir);
    checks.push({
      id: 'xdg_dirs',
      name: 'XDG cache & state directories',
      status: 'pass',
      summary: 'XDG cache and state directories are writable',
      details: { cacheDir, stateDir },
    });
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : String(error);
    checks.push({
      id: 'xdg_dirs',
      name: 'XDG cache & state directories',
      status: 'fail',
      summary: `XDG directory is not writable: ${message}`,
      details: { cacheDir, stateDir },
      hint: 'Check permissions or override WECHAT_PUBLISHER_CACHE_DIR / WECHAT_PUBLISHER_STATE_DIR.',
    });
  }

  // d) Public egress IP detection + WeChat MP IP whitelist URL
  if (offline) {
    checks.push({
      id: 'egress_ip',
      name: 'Public egress IP',
      status: 'skip',
      summary: `Skipped public egress IP check (--offline). Whitelist console: ${WECHAT_IP_WHITELIST_URL}`,
      details: { ipWhitelistUrl: WECHAT_IP_WHITELIST_URL },
    });
  } else {
    try {
      const ip = await fetchEgressIp();
      checks.push({
        id: 'egress_ip',
        name: 'Public egress IP',
        status: 'pass',
        summary: `Public egress IP: ${ip} (WeChat MP IP whitelist: ${WECHAT_IP_WHITELIST_URL})`,
        details: { ip, ipWhitelistUrl: WECHAT_IP_WHITELIST_URL },
      });
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : String(error);
      checks.push({
        id: 'egress_ip',
        name: 'Public egress IP',
        status: 'warn',
        summary: `Could not detect public egress IP (${message}). Whitelist console: ${WECHAT_IP_WHITELIST_URL}`,
        details: { ipWhitelistUrl: WECHAT_IP_WHITELIST_URL },
      });
    }
  }

  // e) Read-only WeChat token check
  let credentialsConfigured = false;
  try {
    const config = loadConfigQuietly(options.config);
    credentialsConfigured = Boolean(config.appId && config.appSecret);
    if (!credentialsConfigured) {
      checks.push({
        id: 'wechat_token',
        name: 'WeChat API token (read-only)',
        status: 'skip',
        summary: 'Local preview ready; WeChat sync credentials not configured',
        details: { credentialsConfigured: false },
      });
    } else if (offline) {
      checks.push({
        id: 'wechat_token',
        name: 'WeChat API token (read-only)',
        status: 'skip',
        summary: 'Skipped WeChat token check (--offline); credentials are configured',
        details: {
          credentialsConfigured: true,
          ...(config.credentialSource ? { credentialSource: config.credentialSource } : {}),
        },
      });
    } else {
      try {
        await checkWeChatToken(config);
        checks.push({
          id: 'wechat_token',
          name: 'WeChat API token (read-only)',
          status: 'pass',
          summary: 'WeChat access token acquired successfully (read-only check)',
          details: {
            credentialsConfigured: true,
            ...(config.credentialSource ? { credentialSource: config.credentialSource } : {}),
          },
        });
      } catch (error: unknown) {
        const message = error instanceof Error ? error.message : String(error);
        const errcode = error instanceof WeChatRejectedError ? error.errcode : undefined;
        const hint = extractHintBlock(message);
        checks.push({
          id: 'wechat_token',
          name: 'WeChat API token (read-only)',
          status: 'fail',
          summary: message,
          details: {
            credentialsConfigured: true,
            ...(errcode !== undefined ? { errcode } : {}),
            ...(config.credentialSource ? { credentialSource: config.credentialSource } : {}),
          },
          ...(hint ? { hint } : {}),
        });
      }
    }
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : String(error);
    checks.push({
      id: 'wechat_token',
      name: 'WeChat API token (read-only)',
      status: 'fail',
      summary: `Failed to load configuration: ${message}`,
    });
  }

  // f) Kroki reachability probe
  if (offline) {
    checks.push({
      id: 'kroki',
      name: 'Kroki diagram service',
      status: 'skip',
      summary: 'Skipped Kroki reachability probe (--offline)',
      details: { url: KROKI_HEALTH_URL },
    });
  } else {
    try {
      await probeKroki();
      checks.push({
        id: 'kroki',
        name: 'Kroki diagram service',
        status: 'pass',
        summary: 'Kroki diagram service is reachable (https://kroki.io)',
        details: { url: KROKI_HEALTH_URL },
      });
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : String(error);
      checks.push({
        id: 'kroki',
        name: 'Kroki diagram service',
        status: 'warn',
        summary: `Kroki diagram service unreachable (${message}); uncached Mermaid diagrams may fail`,
        details: { url: KROKI_HEALTH_URL },
      });
    }
  }

  const ok = !checks.some(check => check.status === 'fail');
  const mode: DoctorReport['mode'] = offline
    ? 'offline'
    : credentialsConfigured
      ? 'full'
      : 'local_only';

  let summary: string;
  if (!ok) {
    summary = 'Doctor found failing checks.';
  } else if (mode === 'local_only') {
    summary = 'Local preview ready; WeChat sync credentials not configured';
  } else if (offline) {
    summary = 'Offline checks passed.';
  } else {
    summary = 'All environment and WeChat connectivity checks passed.';
  }

  return {
    schemaVersion: 1,
    ok,
    mode,
    summary,
    checks,
  };
}

const STATUS_ICON: Record<DoctorCheckStatus, string> = {
  pass: '✅',
  warn: '⚠️ ',
  fail: '❌',
  skip: '⏭️ ',
};

export async function doctorCommand(options: DoctorCommandOptions = {}): Promise<void> {
  const report = await runDoctor(options);

  if (options.json) {
    process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  } else {
    console.log('\n🩺 wechat-pub doctor\n');
    for (const check of report.checks) {
      console.log(`${STATUS_ICON[check.status]} [${check.name}] ${check.summary}`);
      if (check.hint) {
        for (const line of check.hint.split('\n')) {
          console.log(`   ${line}`);
        }
      }
    }
    console.log(`\n${report.ok ? '✅' : '❌'} ${report.summary}\n`);
  }

  if (!report.ok) {
    process.exitCode = 1;
  }
}

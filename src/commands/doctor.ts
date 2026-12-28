import fs from 'fs';
import { isIP } from 'node:net';
import path from 'path';
import axios from 'axios';
import dotenv from 'dotenv';
import { loadConfig } from '../lib/config';
import { getCacheDir, getStateDir } from '../lib/constants';
import { WeChatAPIClient } from '../lib/api-client';
import { ErrorHintContext, formatErrorWithHints } from '../lib/error-hints';
import { WeChatRejectedError } from '../lib/write-outcome';
import { AppConfig } from '../types';

export const REQUIRED_NODE_VERSION = '22.14.0';
export const WECHAT_IP_WHITELIST_URL = 'https://mp.weixin.qq.com/';
export const KROKI_HEALTH_URL = 'https://kroki.io/health';
export const EGRESS_IP_URL = 'https://api.ipify.org?format=json';
export const EGRESS_IP_ENDPOINTS: readonly string[] = [
  'https://4.ipw.cn',
  'https://api.ip.sb/ip',
  EGRESS_IP_URL,
  'https://ifconfig.me/ip',
];

const PROXY_ENV_KEYS = ['HTTP_PROXY', 'HTTPS_PROXY', 'http_proxy', 'https_proxy'] as const;

export function detectProxyEnvVars(env: NodeJS.ProcessEnv): string[] {
  return PROXY_ENV_KEYS.filter(key => typeof env[key] === 'string' && env[key]!.trim() !== '');
}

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
  checkToken?: boolean;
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

function extractHintBlock(message: string, context?: ErrorHintContext): string | undefined {
  const formatted = formatErrorWithHints(message, context);
  const firstLine = `\n❌ Error: ${message}`;
  if (formatted === firstLine) return undefined;
  return formatted.slice(firstLine.length).trim();
}

function verifyDirWritable(dirPath: string): void {
  const probePath = path.join(dirPath, `.doctor-write-probe-${process.pid}-${Date.now()}`);
  fs.writeFileSync(probePath, '');
  fs.unlinkSync(probePath);
}

function isHttpsBaseUrl(rawUrl?: string): boolean {
  if (!rawUrl) return false;
  try {
    const parsed = new URL(rawUrl);
    return parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

function getErrorCode(error: unknown): string | undefined {
  if (typeof error === 'object' && error !== null && 'code' in error) {
    const code = (error as { code?: unknown }).code;
    if (typeof code === 'string' && code.trim()) {
      return code.trim();
    }
  }
  return undefined;
}

function sanitizeConfigError(error: unknown): string {
  if (typeof error === 'object' && error !== null) {
    const err = error as {
      name?: unknown;
      code?: unknown;
      linePos?: Array<{ line?: unknown; col?: unknown }>;
    };
    const isYamlError =
      err.name === 'YAMLParseError' ||
      (Array.isArray(err.linePos) && err.linePos.length > 0);
    if (isYamlError) {
      const code = typeof err.code === 'string' && err.code.trim() ? err.code.trim() : 'YAML_PARSE_ERROR';
      const firstPos = Array.isArray(err.linePos) ? err.linePos[0] : undefined;
      const line = typeof firstPos?.line === 'number' ? firstPos.line : undefined;
      const col = typeof firstPos?.col === 'number' ? firstPos.col : undefined;
      const location =
        line !== undefined && col !== undefined
          ? ` at line ${line}, col ${col}`
          : line !== undefined
            ? ` at line ${line}`
            : '';
      return `Failed to parse configuration YAML (${code}${location})`;
    }
  }

  const code = getErrorCode(error);
  if (code) {
    return `Failed to load configuration (${code})`;
  }
  return 'Failed to load configuration';
}

function detectShadowedKeys(
  env: NodeJS.ProcessEnv,
  dotEnvValues: Record<string, string>,
): string[] {
  const credentialPairs: Array<{ primaryKey: string; legacyKey: string }> = [
    { primaryKey: 'WECHAT_APP_ID', legacyKey: 'APP_ID' },
    { primaryKey: 'WECHAT_APP_SECRET', legacyKey: 'APP_SECRET' },
  ];
  const shadowedKeys: string[] = [];

  for (const { primaryKey, legacyKey } of credentialPairs) {
    const candidates: Array<{ origin: 'process.env' | '.env'; key: string; value: string | undefined }> = [
      { origin: 'process.env', key: primaryKey, value: env[primaryKey] },
      { origin: '.env', key: primaryKey, value: dotEnvValues[primaryKey] },
      { origin: 'process.env', key: legacyKey, value: env[legacyKey] },
      { origin: '.env', key: legacyKey, value: dotEnvValues[legacyKey] },
    ];
    const winner = candidates.find(candidate => Boolean(candidate.value));
    const dotEnvCandidate = dotEnvValues[primaryKey]
      ? { key: primaryKey, value: dotEnvValues[primaryKey] }
      : dotEnvValues[legacyKey]
        ? { key: legacyKey, value: dotEnvValues[legacyKey] }
        : undefined;

    if (
      winner &&
      winner.origin === 'process.env' &&
      dotEnvCandidate &&
      winner.value !== dotEnvCandidate.value
    ) {
      shadowedKeys.push(winner.key);
    }
  }

  return shadowedKeys;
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

function parseEgressIpPayload(data: unknown): string | undefined {
  const raw =
    typeof data === 'object' && data !== null && typeof (data as { ip?: unknown }).ip === 'string'
      ? (data as { ip: string }).ip
      : typeof data === 'string'
        ? data
        : undefined;
  const candidate = raw?.trim();
  if (candidate && isIP(candidate) !== 0) {
    return candidate;
  }
  return undefined;
}

export async function defaultFetchEgressIp(
  endpoints: readonly string[] = EGRESS_IP_ENDPOINTS,
): Promise<string> {
  const failures: string[] = [];
  for (const endpoint of endpoints) {
    try {
      const response = await axios.get<{ ip?: unknown } | string>(endpoint, {
        timeout: 3000,
      });
      const ip = parseEgressIpPayload(response.data);
      if (ip) {
        return ip;
      }
      failures.push(`${endpoint}: invalid IP response`);
    } catch (error: unknown) {
      const code = getErrorCode(error);
      const reason = code ?? (error instanceof Error ? error.message : 'request failed');
      failures.push(`${endpoint}: ${reason}`);
    }
  }
  const detail = failures.length > 0 ? failures[failures.length - 1] : 'no endpoints configured';
  throw new Error(`All egress IP endpoints failed (${detail})`);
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

  // b) .env vs process.env shadowing (matches resolveCredential precedence)
  const dotEnvPath = path.resolve(cwd, '.env');
  try {
    const dotEnvExists = fs.existsSync(dotEnvPath) && fs.statSync(dotEnvPath).isFile();
    const dotEnvValues = dotEnvExists ? dotenv.parse(fs.readFileSync(dotEnvPath, 'utf8')) : {};
    const shadowedKeys = detectShadowedKeys(env, dotEnvValues);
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
  } catch (error: unknown) {
    const code = getErrorCode(error) ?? 'READ_ERROR';
    checks.push({
      id: 'env_shadowing',
      name: 'Credential env shadowing',
      status: 'fail',
      summary: `Failed to read .env file (${code})`,
      details: { dotEnvPath, code },
      hint: 'Check .env file permissions and ownership.',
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
    const proxyEnvVars = detectProxyEnvVars(env);
    const proxyHint =
      proxyEnvVars.length > 0
        ? `Proxy environment detected (${proxyEnvVars.join(', ')}). Egress IP detection may be affected by proxy routing; the authoritative IP is the one reported by WeChat on 40164.`
        : undefined;
    try {
      const ip = await fetchEgressIp();
      checks.push({
        id: 'egress_ip',
        name: 'Public egress IP',
        status: 'pass',
        summary: `Public egress IP: ${ip} (WeChat MP IP whitelist: ${WECHAT_IP_WHITELIST_URL})`,
        details: {
          ip,
          ipWhitelistUrl: WECHAT_IP_WHITELIST_URL,
          ...(proxyEnvVars.length > 0 ? { proxyEnvVars } : {}),
        },
        ...(proxyHint ? { hint: proxyHint } : {}),
      });
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : String(error);
      checks.push({
        id: 'egress_ip',
        name: 'Public egress IP',
        status: 'warn',
        summary: `Could not detect public egress IP (${message}). Whitelist console: ${WECHAT_IP_WHITELIST_URL}`,
        details: {
          ipWhitelistUrl: WECHAT_IP_WHITELIST_URL,
          ...(proxyEnvVars.length > 0 ? { proxyEnvVars } : {}),
        },
        ...(proxyHint ? { hint: proxyHint } : {}),
      });
    }
  }

  // e) Opt-in live WeChat token check (/cgi-bin/token invalidates previous tokens)
  const checkToken = Boolean(options.checkToken);
  const tokenCheckName = checkToken ? 'WeChat API token (live /cgi-bin/token)' : 'WeChat API token';
  let credentialsConfigured = false;
  try {
    const config = loadConfigQuietly(options.config);
    credentialsConfigured = Boolean(config.appId && config.appSecret);
    if (!credentialsConfigured) {
      checks.push({
        id: 'wechat_token',
        name: tokenCheckName,
        status: 'skip',
        summary: 'Local preview ready; WeChat sync credentials not configured',
        details: { credentialsConfigured: false },
      });
    } else if (offline) {
      checks.push({
        id: 'wechat_token',
        name: tokenCheckName,
        status: 'skip',
        summary: 'Skipped WeChat token check (--offline); credentials are configured',
        details: {
          credentialsConfigured: true,
          ...(config.credentialSource ? { credentialSource: config.credentialSource } : {}),
        },
      });
    } else if (!checkToken) {
      checks.push({
        id: 'wechat_token',
        name: tokenCheckName,
        status: 'skip',
        summary:
          'WeChat credentials are configured; skipped live /cgi-bin/token probe (pass --check-token to test; note: requesting a new token invalidates previously issued tokens for the same AppID)',
        details: {
          credentialsConfigured: true,
          ...(config.credentialSource ? { credentialSource: config.credentialSource } : {}),
        },
      });
    } else if (!isHttpsBaseUrl(config.baseUrl)) {
      checks.push({
        id: 'wechat_token',
        name: tokenCheckName,
        status: 'fail',
        summary: 'Refusing to send WeChat credentials over non-HTTPS baseUrl',
        details: {
          credentialsConfigured: true,
          ...(config.credentialSource ? { credentialSource: config.credentialSource } : {}),
        },
        hint: 'Configure an https:// baseUrl (default: https://api.weixin.qq.com) in wechat.config.yml.',
      });
    } else {
      try {
        await checkWeChatToken(config);
        checks.push({
          id: 'wechat_token',
          name: tokenCheckName,
          status: 'pass',
          summary: 'WeChat access token acquired successfully (live /cgi-bin/token probe)',
          details: {
            credentialsConfigured: true,
            ...(config.credentialSource ? { credentialSource: config.credentialSource } : {}),
          },
        });
      } catch (error: unknown) {
        const message = error instanceof Error ? error.message : String(error);
        const errcode = error instanceof WeChatRejectedError ? error.errcode : undefined;
        const rejectedIp = error instanceof WeChatRejectedError ? error.rejectedIp : undefined;
        const hint = extractHintBlock(message, { rejectedIp });
        checks.push({
          id: 'wechat_token',
          name: tokenCheckName,
          status: 'fail',
          summary: message,
          details: {
            credentialsConfigured: true,
            ...(errcode !== undefined ? { errcode } : {}),
            ...(rejectedIp ? { rejectedIp } : {}),
            ...(config.credentialSource ? { credentialSource: config.credentialSource } : {}),
          },
          ...(hint ? { hint } : {}),
        });
      }
    }
  } catch (error: unknown) {
    checks.push({
      id: 'wechat_token',
      name: tokenCheckName,
      status: 'fail',
      summary: sanitizeConfigError(error),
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
    : credentialsConfigured && checkToken
      ? 'full'
      : 'local_only';

  let summary: string;
  if (!ok) {
    summary = 'Doctor found failing checks.';
  } else if (offline) {
    summary = 'Offline checks passed.';
  } else if (!credentialsConfigured) {
    summary = 'Local preview ready; WeChat sync credentials not configured';
  } else if (!checkToken) {
    summary = 'Environment checks passed; live WeChat token probe skipped (pass --check-token to test).';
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

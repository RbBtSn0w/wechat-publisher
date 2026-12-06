import fs from 'fs';
import path from 'path';
import yaml from 'yaml';
import dotenv from 'dotenv';
import { AppConfig } from '../types';

interface CredentialResolution {
  value?: string;
  source?: string;
}

function readDotEnv(cwd: string): Record<string, string> {
  const dotEnvPath = path.resolve(cwd, '.env');
  if (!fs.existsSync(dotEnvPath) || !fs.statSync(dotEnvPath).isFile()) {
    return {};
  }
  return dotenv.parse(fs.readFileSync(dotEnvPath, 'utf8'));
}

function resolveCredential(options: {
  primaryKey: string;
  legacyKey: string;
  dotEnvValues: Record<string, string>;
  ymlValue?: string;
  configLabel: string;
}): CredentialResolution {
  const { primaryKey, legacyKey, dotEnvValues, ymlValue, configLabel } = options;

  const candidates: Array<{ origin: 'process.env' | '.env'; key: string; value: string | undefined }> = [
    { origin: 'process.env', key: primaryKey, value: process.env[primaryKey] },
    { origin: '.env', key: primaryKey, value: dotEnvValues[primaryKey] },
    { origin: 'process.env', key: legacyKey, value: process.env[legacyKey] },
    { origin: '.env', key: legacyKey, value: dotEnvValues[legacyKey] },
  ];

  const winner = candidates.find((candidate) => Boolean(candidate.value));
  const dotEnvCandidate = dotEnvValues[primaryKey]
    ? { key: primaryKey, value: dotEnvValues[primaryKey] }
    : dotEnvValues[legacyKey]
      ? { key: legacyKey, value: dotEnvValues[legacyKey] }
      : undefined;

  if (winner) {
    if (winner.origin === 'process.env' && dotEnvCandidate && winner.value !== dotEnvCandidate.value) {
      const dotEnvTarget = winner.key === dotEnvCandidate.key ? '.env' : `.env (${dotEnvCandidate.key})`;
      console.warn(
        `⚠️ Notice: ${winner.key} from environment variable differs from ${dotEnvTarget} and will take precedence. If you recently updated .env, update or unset ${winner.key} in your shell.`
      );
    }

    if (ymlValue && winner.value !== ymlValue) {
      const sourceLabel = winner.origin === '.env' ? '.env' : 'environment variable';
      console.warn(
        `⚠️ Notice: ${winner.key} from ${sourceLabel} differs from config file (${configLabel}) and will take precedence. If you recently updated the config file, update or unset it.`
      );
    }

    return {
      value: winner.value,
      source: `${winner.origin}:${winner.key}`,
    };
  }

  if (ymlValue) {
    return {
      value: ymlValue,
      source: `config:${configLabel}`,
    };
  }

  return {};
}

export function loadConfig(
  configPath = 'wechat.config.yml',
  options: { requireCredentials?: boolean } = {}
): AppConfig {
  const cwd = process.cwd();
  let fullPath = path.resolve(cwd, configPath);
  let configLabel = path.basename(fullPath);

  // Backward compatibility with older default name
  if (configPath === 'wechat.config.yml') {
    const legacyCandidates = [
      { label: '.wechat.yml', abs: path.resolve(cwd, '.wechat.yml') },
      { label: 'wechat-publisher/.wechat.yml', abs: path.resolve(cwd, 'wechat-publisher', '.wechat.yml') },
    ];

    if (fs.existsSync(fullPath)) {
      configLabel = 'wechat.config.yml';
      for (const candidate of legacyCandidates) {
        if (fs.existsSync(candidate.abs)) {
          console.warn(
            `⚠️ Notice: Found shadowed legacy config file ${candidate.label} alongside wechat.config.yml; ignoring ${candidate.label}.`
          );
        }
      }
    } else {
      const fallback = legacyCandidates.find((candidate) => fs.existsSync(candidate.abs));
      if (fallback) {
        fullPath = fallback.abs;
        configLabel = fallback.label;
        console.warn(
          `⚠️ Deprecation warning: Loading legacy config ${fallback.label}. Please migrate to wechat.config.yml + .env.`
        );
      }
    }
  }

  let ymlConfig: Partial<AppConfig> = {};

  if (fs.existsSync(fullPath)) {
    const fileContents = fs.readFileSync(fullPath, 'utf8');
    ymlConfig = yaml.parse(fileContents) || {};
  }

  const dotEnvValues = readDotEnv(cwd);

  const secretResolution = resolveCredential({
    primaryKey: 'WECHAT_APP_SECRET',
    legacyKey: 'APP_SECRET',
    dotEnvValues,
    ymlValue: ymlConfig.appSecret,
    configLabel,
  });

  const idResolution = resolveCredential({
    primaryKey: 'WECHAT_APP_ID',
    legacyKey: 'APP_ID',
    dotEnvValues,
    ymlValue: ymlConfig.appId,
    configLabel,
  });

  const appId = idResolution.value;
  const appSecret = secretResolution.value;

  if (options.requireCredentials !== false) requireCredentials({ appId, appSecret });

  const credentialSource =
    idResolution.source || secretResolution.source
      ? {
          ...(idResolution.source ? { appId: idResolution.source } : {}),
          ...(secretResolution.source ? { appSecret: secretResolution.source } : {}),
        }
      : undefined;

  return {
    appId: appId || '',
    appSecret: appSecret || '',
    ...(credentialSource ? { credentialSource } : {}),
    baseUrl: ymlConfig.baseUrl || 'https://api.weixin.qq.com',
    siteUrl: ymlConfig.siteUrl || '',
    postsDir: ymlConfig.postsDir || '_posts',
    assetsDir: ymlConfig.assetsDir || 'assets',
    author: ymlConfig.author || '',
    style: ymlConfig.style || 'default',
    footnotes: typeof ymlConfig.footnotes === 'boolean' ? ymlConfig.footnotes : false,
    limits: ymlConfig.limits,
    requestTimeoutMs: ymlConfig.requestTimeoutMs || 15_000,
    maxRetries: ymlConfig.maxRetries ?? 3,
  };
}

export function requireCredentials({ appId, appSecret }: { appId?: string; appSecret?: string }) {
  if (!appId || !appSecret) {
    throw new Error('Missing WeChat AppID or AppSecret. Please set WECHAT_APP_ID and WECHAT_APP_SECRET in your .env file or environment variables.');
  }
}

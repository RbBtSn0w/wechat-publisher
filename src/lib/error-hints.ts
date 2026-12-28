import { isIP } from 'node:net';

const IP_WHITELIST_URL = 'https://mp.weixin.qq.com/';

export interface ErrorHintContext {
  rejectedIp?: string;
}

interface ErrorHint {
  /** Keywords to match against the error message (case-insensitive). */
  patterns: RegExp[];
  /** Builds the hint message to display when matched. */
  buildHint: (message: string, context?: ErrorHintContext) => string;
}

function resolveRejectedIp(message: string, context?: ErrorHintContext): string | undefined {
  if (typeof context?.rejectedIp === 'string' && isIP(context.rejectedIp) !== 0) {
    return context.rejectedIp;
  }
  const match = message.match(/\(rejected IP:\s*([^\s)]+)\)/i);
  const candidate = match?.[1];
  if (candidate && isIP(candidate) !== 0) {
    return candidate;
  }
  return undefined;
}

const ERROR_HINTS: ErrorHint[] = [
  {
    patterns: [
      /ip\s/i,
      /\b40164\b/,
      /invalid\s*ip/i,
      /not\s*in\s*whitelist/i,
      /white\s*list/i,
    ],
    buildHint: (message, context) => {
      const rejectedIp = resolveRejectedIp(message, context);
      if (rejectedIp) {
        return [
          '💡 如果是 IP 白名单问题 (40164)：',
          `   1. 微信服务端实际拒绝的出口 IP：${rejectedIp}`,
          `   2. 请登录微信公众平台（${IP_WHITELIST_URL}），进入「设置与开发 → 基本配置 → IP白名单」添加该 IP；`,
          '   3. 注意：若开启了分流代理/VPN，api.weixin.qq.com 通常走直连出口 IP，而非代理出口 IP，请以上述微信返回的 IP 为准。',
        ].join('\n');
      }
      return [
        '💡 如果是 IP 白名单问题 (40164)：',
        `   1. 请登录微信公众平台（${IP_WHITELIST_URL}），进入「设置与开发 → 基本配置 → IP白名单」更新当前公网出口 IP；`,
        '   2. 注意：若开启了分流代理/VPN，api.weixin.qq.com 通常走直连出口 IP，而非代理出口 IP，可运行 `wechat-pub doctor` 检查出口 IP。',
      ].join('\n');
    },
  },
  {
    patterns: [/\b40125\b/, /invalid\s*appsecret/i],
    buildHint: () => [
      '💡 如果是 AppSecret 无效 (40125)：',
      '   1. 请确认 WECHAT_APP_ID 与 WECHAT_APP_SECRET 匹配且未在公众平台重新生成或重置；',
      '   2. 检查当前终端是否存在继承的环境变量 WECHAT_APP_SECRET 覆盖了 .env（可运行 `unset WECHAT_APP_SECRET` 后重试）。',
    ].join('\n'),
  },
];

/**
 * Builds a formatted error output string with contextual hints.
 *
 * Scans the error message against known patterns and appends helpful
 * remediation hints when a match is found.
 */
export function formatErrorWithHints(message: string, context?: ErrorHintContext): string {
  const lines: string[] = [`\n❌ Error: ${message}`];

  for (const { patterns, buildHint } of ERROR_HINTS) {
    if (patterns.some((p) => p.test(message))) {
      lines.push('');
      lines.push(buildHint(message, context));
    }
  }

  return lines.join('\n');
}

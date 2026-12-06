const IP_WHITELIST_URL = 'https://mp.weixin.qq.com/';

interface ErrorHint {
  /** Keywords to match against the error message (case-insensitive). */
  patterns: RegExp[];
  /** The hint message to display when matched. */
  hint: string;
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
    hint: `💡 如果是 IP 地址问题，请访问微信公众平台后台的「IP白名单」更新 IP 地址：\n   ${IP_WHITELIST_URL}`,
  },
  {
    patterns: [/\b40125\b/, /invalid\s*appsecret/i],
    hint: [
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
export function formatErrorWithHints(message: string): string {
  const lines: string[] = [`\n❌ Error: ${message}`];

  for (const { patterns, hint } of ERROR_HINTS) {
    if (patterns.some((p) => p.test(message))) {
      lines.push('');
      lines.push(hint);
    }
  }

  return lines.join('\n');
}

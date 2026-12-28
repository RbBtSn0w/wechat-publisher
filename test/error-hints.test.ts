import http from 'http';
import { afterEach, describe, expect, it } from 'vitest';
import { WeChatAPIClient } from '../src/lib/api-client';
import { formatErrorWithHints } from '../src/lib/error-hints';
import { WeChatRejectedError } from '../src/lib/write-outcome';

const servers: http.Server[] = [];

afterEach(() => {
  for (const server of servers.splice(0)) {
    server.close();
  }
});

async function clientFor(
  handler: http.RequestListener,
  credentialSource?: { appId?: string; appSecret?: string }
) {
  const server = http.createServer(handler);
  servers.push(server);
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const address = server.address();
  if (!address || typeof address === 'string') {
    throw new Error('No address');
  }
  return new WeChatAPIClient({
    appId: 'app-id-secret-token',
    appSecret: 'super-secret-value-123',
    credentialSource,
    baseUrl: `http://127.0.0.1:${address.port}`,
    postsDir: '_posts',
    assetsDir: 'assets',
    maxRetries: 0,
    requestTimeoutMs: 2_000,
  });
}

describe('formatErrorWithHints', () => {
  it('adds contextual hint for 40125 and invalid appsecret errors', () => {
    const byCode = formatErrorWithHints(
      'Get access token: WeChat rejected the request (code 40125). (appSecret source: process.env:WECHAT_APP_SECRET)'
    );
    expect(byCode).toContain('40125');
    expect(byCode).toContain('WECHAT_APP_ID');
    expect(byCode).toContain('WECHAT_APP_SECRET');
    expect(byCode).toContain('unset WECHAT_APP_SECRET');
    expect(byCode).toContain('.env');

    const byPhrase = formatErrorWithHints('invalid appsecret, view more at mp.weixin.qq.com');
    expect(byPhrase).toContain('unset WECHAT_APP_SECRET');
  });

  it('uses generalized mp.weixin.qq.com IP whitelist URL without hardcoded AppID', () => {
    const out = formatErrorWithHints('invalid ip (40164) not in whitelist');
    expect(out).toContain('https://mp.weixin.qq.com/');
    expect(out).toContain('设置与开发 → 基本配置 → IP白名单');
    expect(out).toContain('分流代理');
    expect(out).toContain('wechat-pub doctor');
    expect(out).not.toContain('wx1ef3c52fafa09019');
    expect(out).not.toContain('undefined');
  });

  it('includes extracted rejected IP and split-tunnel proxy guidance for 40164', () => {
    const error = new WeChatRejectedError('Get access token', 40164, { rejectedIp: '203.0.113.10' });
    const fromMessage = formatErrorWithHints(error.message);
    expect(fromMessage).toContain('203.0.113.10');
    expect(fromMessage).toContain('设置与开发 → 基本配置 → IP白名单');
    expect(fromMessage).toContain('https://mp.weixin.qq.com/');
    expect(fromMessage).toContain('分流代理');
    expect(fromMessage).toContain('api.weixin.qq.com');

    const fromContext = formatErrorWithHints(
      'Get access token: WeChat rejected the request (code 40164).',
      { rejectedIp: '::ffff:203.0.113.10' },
    );
    expect(fromContext).toContain('::ffff:203.0.113.10');
    expect(fromContext).toContain('设置与开发 → 基本配置 → IP白名单');

    const invalidContext = formatErrorWithHints(
      'Get access token: WeChat rejected the request (code 40164).',
      { rejectedIp: '<script>evil</script>' },
    );
    expect(invalidContext).not.toContain('<script>');
    expect(invalidContext).toContain('wechat-pub doctor');
  });
});

describe('WeChatAPIClient 40125 credential source enrichment', () => {
  it('appends non-secret appSecret source on 40125 and pairs with hint without leaking secret values', async () => {
    const client = await clientFor(
      (_req, res) => {
        res.setHeader('content-type', 'application/json');
        res.end(
          JSON.stringify({
            errcode: 40125,
            errmsg: 'invalid appsecret super-secret-value-123 app-id-secret-token',
          })
        );
      },
      { appId: '.env:WECHAT_APP_ID', appSecret: 'process.env:WECHAT_APP_SECRET' }
    );

    const error = await client.getAccessToken().catch((err: unknown) => err);
    expect(error).toBeInstanceOf(Error);
    expect(error).toMatchObject({ code: 'WECHAT_REJECTED', errcode: 40125 });

    const message = (error as Error).message;
    expect(message).toContain('40125');
    expect(message).toContain('(appSecret source: process.env:WECHAT_APP_SECRET)');
    expect(message).not.toContain('super-secret-value-123');
    expect(message).not.toContain('app-id-secret-token');

    const formatted = formatErrorWithHints(message);
    expect(formatted).toContain('(appSecret source: process.env:WECHAT_APP_SECRET)');
    expect(formatted).toContain('unset WECHAT_APP_SECRET');
    expect(formatted).not.toContain('super-secret-value-123');
    expect(formatted).not.toContain('app-id-secret-token');
  });

  it('preserves standard 40125 message when credentialSource.appSecret is not set', async () => {
    const client = await clientFor((_req, res) => {
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({ errcode: 40125, errmsg: 'invalid appsecret' }));
    });

    const error = await client.getAccessToken().catch((err: unknown) => err);
    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).toBe('Get access token: WeChat rejected the request (code 40125).');
  });
});

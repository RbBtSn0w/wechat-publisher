import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, expect, test, vi } from 'vitest';
import { Uploader } from '../src/lib/uploader';
import { WeChatAPIClient } from '../src/lib/api-client';
import { checkBusinessError, extractRejectedIp, WeChatRejectedError } from '../src/lib/write-outcome';
import { validPng } from './helpers/image';

const roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true }); });
function uploader(data: unknown) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'wechat-upload-test-'));
  roots.push(root);
  const file = path.join(root, 'image.png');
  fs.writeFileSync(file, validPng);
  const api = { getAccessToken: vi.fn(async () => 'token'), postMultipart: vi.fn(async () => ({ data })) };
  return { instance: new Uploader(api as unknown as WeChatAPIClient), file, api };
}

for (const data of [{}, { url: '' }, { url: 'javascript:secret-value' }, { url: 'not a url' }]) {
  test(`image success response requires a usable URL: ${JSON.stringify(data)}`, async () => {
    const { instance, file } = uploader(data);
    await expect(instance.uploadImage(file)).rejects.toMatchObject({ code: 'WRITE_RESULT_UNKNOWN' });
  });
}

test('permanent uploads require a nonempty media id', async () => {
  const { instance, file } = uploader({ media_id: '' });
  await expect(instance.uploadPermanentImage(file)).rejects.toMatchObject({ code: 'WRITE_RESULT_UNKNOWN' });
});

test('business rejects never disclose remote messages', async () => {
  const { instance, file } = uploader({ errcode: 40001, errmsg: 'secret-value' });
  const error = await instance.uploadImage(file).catch(error => error);
  expect(error).toMatchObject({ code: 'WECHAT_REJECTED', errcode: 40001 });
  expect(String(error)).not.toContain('secret-value');
});

test('validated image and permanent media successes retain their results', async () => {
  const { instance, file } = uploader({ url: 'https://wechat/image', media_id: 'media' });
  await expect(instance.uploadImage(file)).resolves.toBe('https://wechat/image');
  await expect(instance.uploadPermanentImage(file)).resolves.toBe('media');
});

test('direct content uploads enforce the endpoint byte limit before token acquisition', async () => {
  const { instance, file, api } = uploader({ url: 'https://wechat/image' });
  fs.appendFileSync(file, Buffer.alloc(1024 * 1024 - fs.statSync(file).size));
  await expect(instance.uploadImage(file)).rejects.toThrow(/1.*MiB/);
  expect(api.getAccessToken).not.toHaveBeenCalled();
  expect(api.postMultipart).not.toHaveBeenCalled();
});

test('extracts strictly validated IPv4 from 40164 errmsg without leaking other text', () => {
  let caught: unknown;
  try {
    checkBusinessError(
      { errcode: 40164, errmsg: 'invalid ip 203.0.113.10, not in whitelist rid: secret-rid' },
      'Get access token',
    );
  } catch (error) {
    caught = error;
  }
  expect(caught).toBeInstanceOf(WeChatRejectedError);
  const err = caught as WeChatRejectedError;
  expect(err.errcode).toBe(40164);
  expect(err.rejectedIp).toBe('203.0.113.10');
  expect(err.message).toBe('Get access token: WeChat rejected the request (code 40164). (rejected IP: 203.0.113.10)');
  expect(err.message).not.toContain('secret-rid');
  expect(err.message).not.toContain('not in whitelist');
});

test('extracts IPv6 and IPv6-mapped IPv4 from 40164 errmsg and prefers first valid IP', () => {
  expect(extractRejectedIp('invalid ip 2001:db8::1, not in whitelist')).toBe('2001:db8::1');
  expect(extractRejectedIp('invalid ip ::ffff:203.0.113.10, not in whitelist')).toBe('::ffff:203.0.113.10');
  expect(extractRejectedIp('invalid ip 203.0.113.10 ipv6 ::ffff:203.0.113.10, not in whitelist')).toBe('203.0.113.10');
  expect(extractRejectedIp('invalid ip [2001:db8::1].')).toBe('2001:db8::1');
  expect(extractRejectedIp('invalid ip 203.0.113.10...')).toBe('203.0.113.10');
  expect(extractRejectedIp('...203.0.113.10;!?')).toBe('203.0.113.10');
});

test('trims token punctuation in linear time on long repeated punctuation', () => {
  const start = performance.now();
  const result = extractRejectedIp(`invalid ip x${'.'.repeat(40_000)}x`);
  const elapsedMs = performance.now() - start;
  expect(result).toBeUndefined();
  expect(elapsedMs).toBeLessThan(200);
});

test('rejects malformed or untrusted 40164 errmsg payloads cleanly', () => {
  let caught: unknown;
  try {
    checkBusinessError(
      { errcode: 40164, errmsg: 'invalid ip 999.999.999.999 secret=xyz <script>alert(1)</script>' },
      'Get access token',
    );
  } catch (error) {
    caught = error;
  }
  expect(caught).toBeInstanceOf(WeChatRejectedError);
  const err = caught as WeChatRejectedError;
  expect(err.rejectedIp).toBeUndefined();
  expect(err.message).toBe('Get access token: WeChat rejected the request (code 40164).');
  expect(err.message).not.toContain('999.999.999.999');
  expect(err.message).not.toContain('secret=xyz');
  expect(err.message).not.toContain('<script>');
});

test('ignores errmsg IP for non-40164 errors and constructor rejects invalid options', () => {
  let caught: unknown;
  try {
    checkBusinessError(
      { errcode: 40001, errmsg: 'invalid credential from 203.0.113.10 secret=xyz' },
      'Get access token',
    );
  } catch (error) {
    caught = error;
  }
  expect(caught).toBeInstanceOf(WeChatRejectedError);
  const err = caught as WeChatRejectedError;
  expect(err.rejectedIp).toBeUndefined();
  expect(err.message).toBe('Get access token: WeChat rejected the request (code 40001).');
  expect(err.message).not.toContain('203.0.113.10');
  expect(err.message).not.toContain('secret=xyz');

  const forgedNon40164 = new WeChatRejectedError('Get access token', 40001, { rejectedIp: '203.0.113.10' });
  expect(forgedNon40164.rejectedIp).toBeUndefined();
  expect(forgedNon40164.message).not.toContain('203.0.113.10');

  const forgedInvalidIp = new WeChatRejectedError('Get access token', 40164, { rejectedIp: 'not-an-ip' });
  expect(forgedInvalidIp.rejectedIp).toBeUndefined();
  expect(forgedInvalidIp.message).not.toContain('not-an-ip');
});

import { validPng } from './helpers/image';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { publishDirCommand } from '../src/commands/publish-dir';
import { Uploader } from '../src/lib/uploader';
import { UnknownWriteOutcomeError, WeChatAPIClient } from '../src/lib/api-client';
import { TEMP_PATHS } from '../src/lib/constants';

beforeEach(() => {
  for (const key of ['WECHAT_APP_ID', 'WECHAT_APP_SECRET', 'APP_ID', 'APP_SECRET']) {
    vi.stubEnv(key, undefined);
  }
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

test('publish-dir dry-run accepts a configured title limit without credentials or API requests', async ({ onTestFinished }) => {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'wechat-pub-command-'));
  onTestFinished(() => fs.rmSync(cwd, { recursive: true, force: true }));
  const config = path.join(cwd, 'project.yml');
  fs.writeFileSync(config, 'limits:\n  title: 65\n');
  const draftDir = path.join(cwd, 'draft');
  fs.mkdirSync(draftDir);
  fs.writeFileSync(path.join(draftDir, 'image.png'), validPng);
  fs.writeFileSync(
    path.join(draftDir, 'draft.json'),
    JSON.stringify({
      articles: [
        {
          article_type: 'newspic',
          title: 'a'.repeat(65),
          content: 'hello',
          image_info: {
            image_list: [{ image_media_id: 'local://image.png' }],
          },
        },
      ],
    })
  );
  const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
  const token = vi.spyOn(WeChatAPIClient.prototype, 'getAccessToken').mockRejectedValue(new Error('Unexpected API request'));
  const exitSpy = vi.spyOn(process, 'exit').mockImplementation(code => {
    throw new Error(`process.exit(${code})`);
  });

  await publishDirCommand(draftDir, { dryRun: true, config });

  expect(log).toHaveBeenCalledWith('Resolved placeholders: 1');
  expect(token).not.toHaveBeenCalled();
  expect(exitSpy).not.toHaveBeenCalled();
});

test('publish-dir requires credentials before attempting to add a draft', async ({ onTestFinished }) => {
  const draftDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wechat-pub-command-'));
  onTestFinished(() => fs.rmSync(draftDir, { recursive: true, force: true }));
  fs.writeFileSync(
    path.join(draftDir, 'draft.json'),
    JSON.stringify({
      articles: [
        {
          article_type: 'newspic',
          content: 'hello',
          image_info: {
            image_list: [{ image_media_id: 'existing-media-id' }],
          },
        },
      ],
    })
  );
  const add = vi.spyOn(WeChatAPIClient.prototype, 'addDraft').mockResolvedValue('unexpected');
  vi.spyOn(console, 'log').mockImplementation(() => undefined);
  const errors: string[] = [];
  vi.spyOn(console, 'error').mockImplementation(message => errors.push(String(message)));
  vi.spyOn(process, 'exit').mockImplementation(code => {
    throw new Error(`process.exit(${code})`);
  });

  await expect(
    publishDirCommand(draftDir, { dryRun: false, config: path.join(draftDir, 'missing.yml') })
  ).rejects.toThrow(/process\.exit\(1\)/);

  expect(errors.join('\n')).toMatch(/Missing WeChat AppID or AppSecret/);
  expect(add).not.toHaveBeenCalled();
});

test.each([true, false])('publish-dir rejects a later batch item over the configured byte limit (dryRun=%s)', async dryRun => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'wechat-batch-limits-'));
  try {
    const config = path.join(root, 'project.yml');
    fs.writeFileSync(config, 'appId: test-app\nappSecret: test-secret\nlimits:\n  contentBytes: 5\n');
    for (const [name, content] of [['01-first', '中'], ['02-second', '中文']]) {
      const directory = path.join(root, name);
      fs.mkdirSync(directory);
      fs.writeFileSync(path.join(directory, 'draft.json'), JSON.stringify({
        articles: [{ title: name, content, thumb_media_id: 'existing-cover' }],
      }));
    }
    const add = vi.spyOn(WeChatAPIClient.prototype, 'addDraft').mockResolvedValue('unexpected');
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    vi.spyOn(process, 'exit').mockImplementation(code => { throw new Error(`process.exit(${code})`); });

    await expect(publishDirCommand(root, { all: true, dryRun, config })).rejects.toThrow('process.exit(1)');

    expect(error).toHaveBeenCalledWith(expect.stringContaining('Article content exceeds 5 UTF-8 bytes (actual: 6).'));
    expect(log).not.toHaveBeenCalledWith(expect.stringContaining('Resolved payload saved to:'));
    expect(add).not.toHaveBeenCalled();
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('publish-dir --all dry-runs multiple draft subdirectories', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'wechat-pub-batch-'));
  const d1 = path.join(root, '01-first');
  const d2 = path.join(root, '02-second');
  fs.mkdirSync(d1);
  fs.mkdirSync(d2);
  fs.writeFileSync(path.join(d1, 'img1.png'), validPng);
  fs.writeFileSync(path.join(d2, 'img2.png'), validPng);

  fs.writeFileSync(
    path.join(d1, 'draft.json'),
    JSON.stringify({
      articles: [
        {
          article_type: 'newspic',
          content: 'd1',
          image_info: { image_list: [{ image_media_id: 'local://img1.png' }] },
        },
      ],
    })
  );
  fs.writeFileSync(
    path.join(d2, 'draft.json'),
    JSON.stringify({
      articles: [
        {
          article_type: 'newspic',
          content: 'd2',
          image_info: { image_list: [{ image_media_id: 'local://img2.png' }] },
        },
      ],
    })
  );

  const logs: string[] = [];
  vi.spyOn(console, 'log').mockImplementation(msg => logs.push(String(msg)));
  const exitSpy = vi.spyOn(process, 'exit').mockImplementation(code => {
    throw new Error(`process.exit(${code})`);
  });

  await publishDirCommand(root, { all: true, dryRun: true, config: path.join(root, 'missing.yml') });

  expect(exitSpy).not.toHaveBeenCalled();
  expect(logs.join('\n')).toContain('Batch completed: 2 / 2 drafts processed successfully.');
});

test('publish-dir dry-run resolves news article with local:// body images without false-positive preflight failure', async () => {
  const draftDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wechat-pub-news-'));
  fs.writeFileSync(path.join(draftDir, 'cover.png'), validPng);
  fs.writeFileSync(path.join(draftDir, 'body.png'), validPng);
  fs.writeFileSync(
    path.join(draftDir, 'draft.json'),
    JSON.stringify({
      articles: [
        {
          article_type: 'news',
          title: 'News with body image',
          thumb_media_id: 'local://cover.png',
          content: '<p>Image: <img src="local://body.png"></p>',
        },
      ],
    })
  );

  vi.spyOn(console, 'log').mockImplementation(() => undefined);
  const exitSpy = vi.spyOn(process, 'exit').mockImplementation(code => {
    throw new Error(`process.exit(${code})`);
  });

  await publishDirCommand(draftDir, { dryRun: true, config: path.join(draftDir, 'missing.yml') });
  expect(exitSpy).not.toHaveBeenCalled();
});

test('publish-dir --all validates later directories before uploading the first', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'wechat-batch-gate-'));
  for (const name of ['01-valid', '02-invalid']) {
    const directory = path.join(root, name);
    fs.mkdirSync(directory);
    fs.writeFileSync(path.join(directory, 'image.png'), validPng);
    fs.writeFileSync(path.join(directory, 'draft.json'), JSON.stringify({ articles: [{
      title: name, content: name.includes('invalid') ? '[TODO: unfinished]' : '<img src="local://image.png">',
      thumb_media_id: 'existing-cover',
    }] }));
  }
  vi.stubEnv('WECHAT_APP_ID', root);
  vi.stubEnv('WECHAT_APP_SECRET', 'test-secret');
  const upload = vi.spyOn(Uploader.prototype, 'uploadImage').mockResolvedValue('https://wechat/image');
  const add = vi.spyOn(WeChatAPIClient.prototype, 'addDraft').mockResolvedValue('draft');
  vi.spyOn(console, 'log').mockImplementation(() => undefined);
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
  vi.spyOn(process, 'exit').mockImplementation(code => { throw new Error(`process.exit(${code})`); });
  await expect(publishDirCommand(root, { all: true, config: path.join(root, 'missing.yml') })).rejects.toThrow(/process.exit/);
  expect(upload).not.toHaveBeenCalled();
  expect(add).not.toHaveBeenCalled();
  fs.rmSync(root, { recursive: true, force: true });
});


test('publish-dir --all stops after an unknown write without uploading subsequent directories', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'wechat-batch-unknown-'));
  try {
    vi.spyOn(TEMP_PATHS, 'base', 'get').mockReturnValue(path.join(root, 'cache'));
    for (const name of ['01-first', '02-second']) {
      const directory = path.join(root, name);
      fs.mkdirSync(directory);
      fs.writeFileSync(path.join(directory, 'image.png'), validPng);
      fs.writeFileSync(path.join(directory, 'draft.json'), JSON.stringify({ articles: [{
        title: name,
        content: '<img src="local://image.png">',
        thumb_media_id: 'existing-cover',
      }] }));
    }
    vi.stubEnv('WECHAT_APP_ID', 'isolated-account');
    vi.stubEnv('WECHAT_APP_SECRET', 'test-secret');
    const upload = vi.spyOn(Uploader.prototype, 'uploadImage').mockResolvedValue('https://wechat/image');
    const add = vi.spyOn(WeChatAPIClient.prototype, 'addDraft').mockRejectedValue(new UnknownWriteOutcomeError('Add draft'));
    const logs: string[] = [];
    const errors: string[] = [];
    vi.spyOn(console, 'log').mockImplementation(message => logs.push(String(message)));
    vi.spyOn(console, 'error').mockImplementation(message => errors.push(String(message)));
    vi.spyOn(process, 'exit').mockImplementation(code => { throw new Error(`process.exit(${code})`); });

    await expect(publishDirCommand(root, { all: true, config: path.join(root, 'missing.yml') })).rejects.toThrow('process.exit(1)');

    expect(add).toHaveBeenCalledTimes(1);
    expect(add.mock.calls[0][0][0].title).toBe('01-first');
    expect(upload).toHaveBeenCalledTimes(1);
    expect(upload.mock.calls[0][0]).toBe(fs.realpathSync(path.join(root, '01-first', 'image.png')));
    expect(errors.join('\n')).toContain('remote write result is unknown');
    expect(errors.join('\n')).toContain('verify the remote state before retrying');
    expect(logs.join('\n')).not.toContain('Batch completed');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

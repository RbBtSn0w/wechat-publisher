import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import sharp from 'sharp';
import { expect, test } from 'vitest';
import { runCli, withDraftEndpoint } from './helpers/receipt-cli';

const cover = fs.readFileSync(path.resolve(__dirname, '../docs/fixtures/sync-result-v1/cover.png'));

function writePost(root: string, name: string, title: string) {
  fs.writeFileSync(path.join(root, 'cover.png'), cover);
  fs.writeFileSync(path.join(root, name), `---\ntitle: ${title}\ncover: cover.png\n---\nSynthetic field notes.`);
}

async function sync(root: string, post: string, content: string, ...args: string[]) {
  const result = await runCli(root, ['sync', post, '--json', '--content-id', content, '--binding-dir', 'bindings', ...args]);
  return { ...result, receipt: result.stdout ? JSON.parse(result.stdout) : null };
}

test('an explicit binding edits the same slot after title and filename changes', async () => {
  const remote = [
    { media_id: 'chosen-draft', content: { news_item: [
      { title: 'Neighbor', content: '<p>First</p>' }, { title: 'Original', content: '<p>Second</p>' },
    ] } },
    { media_id: 'unrelated-draft', content: { news_item: [{ title: 'Renamed', content: '<p>Unrelated</p>' }] } },
  ];
  await withDraftEndpoint((route, body, res) => {
    if (route === 'draft/batchget') res.end(JSON.stringify({ item: remote }));
    else if (route === 'draft/update') {
      const data = JSON.parse(body);
      expect([data.media_id, data.index]).toEqual(['chosen-draft', 1]);
      remote[0].content.news_item[1] = data.articles;
      res.end('{"errcode":0}');
    } else res.writeHead(404).end();
  }, async (root, calls) => {
    writePost(root, 'original.md', 'Original');
    const bind = await sync(root, 'original.md', 'story', '--bind-draft', 'chosen-draft', '--draft-index', '1');
    expect(bind.code, bind.stderr).toBe(0);
    expect(bind.receipt.binding).toMatchObject({ contentId: 'story', confirmedVersion: null, mediaId: 'chosen-draft', index: 1 });
    const revision = bind.receipt.binding.revision;
    writePost(root, 'renamed.md', 'Renamed');
    const after = await sync(root, 'renamed.md', 'story', '--expected-revision', revision, '--force');
    expect(after.receipt).toMatchObject({ status: 'updated', draft: { mediaId: 'chosen-draft', index: 1 } });
    expect(after.receipt.binding.confirmedVersion).toBe(after.receipt.binding.version);
    expect(after.receipt.binding.revision).not.toBe(revision);
    expect(remote[0].content.news_item.map(item => item.title)).toEqual(['Neighbor', 'Renamed']);
    expect(remote[1].content.news_item[0].content).toBe('<p>Unrelated</p>');
    const stale = await sync(root, 'original.md', 'story', '--expected-revision', revision, '--force');
    expect(stale.receipt.diagnostics[0].code).toBe('BINDING_REVISION_CONFLICT');
    expect(calls.filter(route => route === 'draft/update')).toHaveLength(1);
    expect(calls).not.toContain('draft/add');
  });
}, 45000);

test('unknown creation persists across processes and refuses a second write', async () => {
  await withDraftEndpoint((route, _body, res) => {
    if (route === 'draft/add') res.destroy();
    else if (route === 'draft/batchget') res.end('{"item":[]}');
    else res.writeHead(404).end();
  }, async (root, calls) => {
    writePost(root, 'article.md', 'Original');
    const missing = await sync(root, 'article.md', 'story');
    expect(missing.receipt.diagnostics[0].code).toBe('BINDING_NOT_FOUND');
    const first = await sync(root, 'article.md', 'story', '--create-draft');
    expect(first.receipt.status).toBe('uncertain');
    const retry = await sync(root, 'article.md', 'story', '--create-draft');
    expect(retry.receipt.diagnostics[0].code).toBe('BINDING_WRITE_PENDING');
    expect(calls.filter(route => route === 'draft/add')).toHaveLength(1);
  });
}, 40000);

test('read-only recovery accepts escaped theme fonts but rejects changed draft content', async () => {
  let submitted: { content: string } | undefined;
  let contentChanged = true;
  await withDraftEndpoint((route, body, res) => {
    if (route === 'draft/add') {
      submitted = JSON.parse(body).articles[0];
      res.end('{"media_id":"escaped-draft"}');
    } else if (route === 'draft/batchget' && submitted) {
      const escaped = submitted.content.replace(/^(<div style="font-family:[^";]*;)/, fonts =>
        fonts.replaceAll("'", '&#39;'));
      const content = contentChanged ? escaped.replace('Synthetic field notes.', 'Different text.') : escaped;
      res.end(JSON.stringify({ item: [{ media_id: 'escaped-draft', content: { news_item: [{ ...submitted, content }] } }] }));
    } else res.writeHead(404).end();
  }, async (root, calls) => {
    fs.appendFileSync(path.join(root, 'wechat.config.yml'), '\nstyle: apple\n');
    writePost(root, 'article.md', 'Original');
    const pending = await sync(root, 'article.md', 'story', '--create-draft');
    expect(submitted?.content).toMatch(/^<div style="font-family:[^";]*'/);
    expect(pending.receipt.binding).toMatchObject({ state: 'write_pending', mediaId: 'escaped-draft', index: 0 });
    const args = ['--expected-revision', pending.receipt.binding.revision, '--reconcile'];
    const changed = await sync(root, 'article.md', 'story', ...args);
    expect(changed.receipt.diagnostics[0].code).toBe('BINDING_RECOVERY_UNVERIFIED');

    contentChanged = false;
    const recovered = await sync(root, 'article.md', 'story', ...args);
    expect(recovered.receipt.diagnostics[0].code).toBe('DRAFT_RECOVERED');
    expect(recovered.receipt.binding).toMatchObject({ state: 'current', mediaId: 'escaped-draft', index: 0 });
    expect(calls.filter(route => route === 'draft/add')).toHaveLength(1);
    expect(calls).not.toContain('draft/update');
  });
}, 45000);

test('preview receipts detect cover and rendering changes and remain local', async () => {
  await withDraftEndpoint((_route, _body, res) => res.writeHead(404).end(), async (root, calls) => {
    writePost(root, 'article.md', 'Original');
    fs.appendFileSync(path.join(root, 'article.md'), '\n\n![Synthetic image](local://cover.png)\n');
    const initial = await sync(root, 'article.md', 'story', '--dry-run', '--preview-output', 'initial.html');
    expect(initial.code, initial.stderr).toBe(0);
    const bytes = fs.readFileSync(path.join(root, 'initial.html'));
    expect(bytes.toString()).toContain('Synthetic field notes.');
    expect(bytes.toString()).toContain('data:image/png;base64,');
    expect(initial.receipt.binding.preview).toEqual({
      path: path.join(root, 'initial.html'), sha256: createHash('sha256').update(bytes).digest('hex'),
    });
    await sharp({ create: { width: 2, height: 2, channels: 3, background: 'blue' } }).png().toFile(path.join(root, 'cover.png'));
    const changed = await sync(root, 'article.md', 'story', '--dry-run');
    expect(changed.receipt.source.sha256).toBe(initial.receipt.source.sha256);
    expect(changed.receipt.binding.version).not.toBe(initial.receipt.binding.version);
    const config = path.join(root, 'wechat.config.yml');
    fs.appendFileSync(config, '\nstyle: apple\n');
    const styled = await sync(root, 'article.md', 'story', '--dry-run');
    expect(styled.receipt.binding.version).not.toBe(changed.receipt.binding.version);
    const occupied = await sync(root, 'article.md', 'story', '--dry-run', '--preview-output', 'initial.html');
    expect(occupied.receipt.diagnostics[0].code).toBe('BINDING_PREVIEW_FAILED');
    expect(fs.readFileSync(path.join(root, 'initial.html'))).toEqual(bytes);
    expect(calls).toEqual([]);
  });
}, 45000);

test('an account mismatch, moved slot, and competing identity fail before writing', async () => {
  const first = { title: 'First', content: '<p>First</p>' };
  const second = { title: 'Second', content: '<p>Second</p>' };
  const articles = [first, second];
  await withDraftEndpoint((route, _body, res) => {
    if (route === 'draft/batchget') res.end(JSON.stringify({ item: [{ media_id: 'draft', content: { news_item: articles } }] }));
    else res.writeHead(404).end();
  }, async (root, calls) => {
    writePost(root, 'article.md', 'Changed');
    const bind = await sync(root, 'article.md', 'story', '--bind-draft', 'draft', '--draft-index', '0');
    expect(bind.receipt.diagnostics[0].code).toBe('DRAFT_BOUND');
    const duplicate = await sync(root, 'article.md', 'other-story', '--bind-draft', 'draft', '--draft-index', '0');
    expect(duplicate.receipt.diagnostics[0].code).toBe('BOUND_SLOT_IN_USE');
    articles.reverse();
    const expected = ['--expected-revision', bind.receipt.binding.revision, '--force'];
    const moved = await sync(root, 'article.md', 'story', ...expected);
    expect(moved.receipt.diagnostics[0].code).toBe('BOUND_DRAFT_CHANGED');
    articles.splice(0);
    const deleted = await sync(root, 'article.md', 'story', ...expected);
    expect(deleted.receipt.diagnostics[0].code).toBe('BOUND_DRAFT_CHANGED');
    const config = path.join(root, 'wechat.config.yml');
    const other = fs.readFileSync(config, 'utf8').replace('appId: synthetic-account', 'appId: other-account');
    fs.writeFileSync(config, other);
    const before = [...calls];
    const wrong = await sync(root, 'article.md', 'story', ...expected);
    expect(wrong.receipt.diagnostics[0].code).toBe('BINDING_ACCOUNT_MISMATCH');
    expect(calls).toEqual(before);
    expect(calls.every(route => ['token', 'draft/batchget'].includes(route))).toBe(true);
  });
}, 45000);

test('the store serializes processes and does not reuse another draft with the same title', async () => {
  const original = { media_id: 'existing', content: { news_item: [{ title: 'Shared title', content: '<p>Other article</p>' }] } };
  const drafts = [original];
  let creationStarted!: () => void;
  let releaseCreate!: () => void;
  const creation = new Promise<void>(resolve => { creationStarted = resolve; });
  const release = new Promise<void>(resolve => { releaseCreate = resolve; });
  await withDraftEndpoint((route, body, res) => {
    if (route === 'draft/batchget') res.end(JSON.stringify({ item: drafts }));
    else if (route === 'draft/add') {
      const command = JSON.parse(body);
      creationStarted();
      void release.then(() => {
        drafts.push({ media_id: 'new', content: { news_item: command.articles } });
        res.end('{"media_id":"new"}');
      });
    } else res.writeHead(404).end();
  }, async (root, calls) => {
    writePost(root, 'article.md', 'Shared title');
    const first = sync(root, 'article.md', 'story', '--create-draft');
    try {
      const started = await Promise.race([creation.then(() => true), first.then(() => false)]);
      expect(started).toBe(true);
      const conflicting = await sync(root, 'article.md', 'story', '--create-draft');
      expect(conflicting.receipt.diagnostics[0].code).toBe('BINDING_STORE_BUSY');
    } finally { releaseCreate(); }
    const result = await first;
    expect(result.receipt).toMatchObject({ status: 'created', draft: { mediaId: 'new', index: 0 }, binding: { state: 'current' } });
    const unchanged = await sync(root, 'article.md', 'story', '--expected-revision', result.receipt.binding.revision);
    expect(unchanged.receipt.diagnostics[0].code).toBe('DRAFT_ALREADY_CURRENT');
    expect(original.content.news_item[0].content).toBe('<p>Other article</p>');
    expect(calls.filter(route => route === 'draft/add')).toHaveLength(1);
    expect(calls).not.toContain('draft/update');
  });
}, 45000);

test('a readback rejection after a confirmed creation leaves the known draft pending', async () => {
  await withDraftEndpoint((route, _body, res) => {
    if (route === 'draft/add') res.end('{"media_id":"unverified"}');
    else if (route === 'draft/batchget') res.end('{"errcode":40007}');
    else res.writeHead(404).end();
  }, async (root, calls) => {
    writePost(root, 'article.md', 'Original');
    const first = await sync(root, 'article.md', 'story', '--create-draft');
    expect(first.receipt).toMatchObject({
      status: 'uncertain', draft: null, binding: { state: 'write_pending', mediaId: 'unverified', confirmedVersion: null },
    });
    const retry = await sync(root, 'article.md', 'story', '--create-draft');
    expect(retry.receipt.diagnostics[0].code).toBe('BINDING_WRITE_PENDING');
    expect(calls.filter(route => route === 'draft/add')).toHaveLength(1);
  });
}, 40000);

test('token failure before a draft request leaves the binding available for retry', async () => {
  let tokenWorks = false;
  let article: unknown;
  await withDraftEndpoint((route, body, res) => {
    if (route === 'draft/add') {
      [article] = JSON.parse(body).articles;
      res.end('{"media_id":"created"}');
    } else if (route === 'draft/batchget') {
      const { title, content, digest, article_type } = article as Record<string, unknown>;
      res.end(JSON.stringify({ item: [{ media_id: 'created', content: { news_item: [
        { title, content, digest, article_type, need_open_comment: '0' },
      ] } }] }));
    } else res.writeHead(404).end();
  }, async (root, calls) => {
    fs.writeFileSync(path.join(root, 'article.md'), '---\ntitle: Original\narticle_type: newspic\n---\nSynthetic draft.');
    const failed = await sync(root, 'article.md', 'story', '--create-draft');
    expect(failed.receipt.status).not.toBe('uncertain');
    expect(failed.receipt.binding.state).toBe('unbound');
    expect(calls).toEqual(['token']);
    tokenWorks = true;
    const recovered = await sync(root, 'article.md', 'story', '--create-draft');
    expect(recovered.receipt.status).toBe('created');
    expect(calls.filter(route => route === 'draft/add')).toHaveLength(1);
  }, res => {
    if (tokenWorks) res.end('{"access_token":"synthetic-token","expires_in":1800}');
    else res.writeHead(500).end();
  });
}, 40000);

test.each([
  ['author', 'Different author'], ['digest', 'Different digest'], ['article_type', 'newspic'],
  ['need_open_comment', 1], ['only_fans_can_comment', 1], ['thumb_media_id', 'different-cover'],
] as const)('a material readback mismatch in %s keeps the version pending', async (field, value) => {
  let article: Record<string, unknown>;
  await withDraftEndpoint((route, body, res) => {
    if (route === 'draft/add') {
      [article] = JSON.parse(body).articles;
      res.end('{"media_id":"created"}');
    } else if (route === 'draft/batchget') {
      res.end(JSON.stringify({ item: [{ media_id: 'created', content: { news_item: [{ ...article, [field]: value }] } }] }));
    } else res.writeHead(404).end();
  }, async (root, calls) => {
    writePost(root, 'article.md', 'Original');
    const result = await sync(root, 'article.md', 'story', '--create-draft');
    expect(result.receipt).toMatchObject({
      status: 'uncertain', binding: { state: 'write_pending', confirmedVersion: null },
    });
    expect(calls.filter(route => route === 'draft/add')).toHaveLength(1);
  });
}, 40000);

test('the platform default digest can confirm a news write that leaves the digest empty', async () => {
  let article: Record<string, unknown>;
  await withDraftEndpoint((route, body, res) => {
    if (route === 'draft/add') {
      [article] = JSON.parse(body).articles;
      expect(article.digest).toBe('');
      res.end('{"media_id":"default-digest"}');
    } else if (route === 'draft/batchget') {
      res.end(JSON.stringify({ item: [{ media_id: 'default-digest', content: { news_item: [
        { ...article, digest: 'Synthetic field notes.' },
      ] } }] }));
    } else res.writeHead(404).end();
  }, async (root, calls) => {
    writePost(root, 'article.md', 'Original');
    const file = path.join(root, 'article.md');
    fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace('cover: cover.png', 'cover: cover.png\ndescription: ""'));
    const written = await sync(root, 'article.md', 'story', '--create-draft');
    expect(written.receipt).toMatchObject({ status: 'created', binding: { state: 'current', mediaId: 'default-digest' } });
    const unchanged = await sync(root, 'article.md', 'story', '--expected-revision', written.receipt.binding.revision);
    expect(unchanged.receipt.diagnostics[0].code).toBe('DRAFT_ALREADY_CURRENT');
    expect(calls.filter(route => route === 'draft/add')).toHaveLength(1);
  });
}, 40000);

test('bound picture drafts distinguish ordered images and refuse an external reorder', async () => {
  const pictures = (ids: string[]) => ({
    title: 'Pictures', content: '<p>Same description</p>', article_type: 'newspic',
    image_info: { image_list: ids.map(image_media_id => ({ image_media_id })) },
  });
  const articles = [pictures(['image-a', 'image-b']), pictures(['image-c', 'image-d'])];
  await withDraftEndpoint((route, _body, res) => {
    if (route === 'draft/batchget') res.end(JSON.stringify({ item: [{ media_id: 'picture-draft', content: { news_item: articles } }] }));
    else res.writeHead(405).end();
  }, async (root, calls) => {
    fs.writeFileSync(path.join(root, 'article.md'), '---\ntitle: Pictures\narticle_type: newspic\n---\nSame description.');
    const binding = await sync(root, 'article.md', 'story', '--bind-draft', 'picture-draft', '--draft-index', '1');
    expect(binding.receipt).toMatchObject({ diagnostics: [{ code: 'DRAFT_BOUND' }], binding: { index: 1 } });
    articles[1].image_info.image_list.reverse();
    const changed = await sync(root, 'article.md', 'story', '--expected-revision', binding.receipt.binding.revision, '--force');
    expect(changed.receipt.diagnostics[0].code).toBe('BOUND_DRAFT_CHANGED');
    expect(calls).toEqual(['token', 'draft/batchget', 'token', 'draft/batchget']);
  });
}, 40000);

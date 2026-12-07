import fs from 'node:fs';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { expect, test } from 'vitest';
import { runCli, withDraftEndpoint } from './helpers/receipt-cli';

const cover = fs.readFileSync(path.resolve(__dirname, '../docs/fixtures/sync-result-v1/cover.png'));

function writePost(root: string, title = 'Field notes') {
  fs.writeFileSync(path.join(root, 'cover.png'), cover);
  fs.writeFileSync(path.join(root, 'article.md'), `---\ntitle: ${title}\ncover: cover.png\n---\nSynthetic article.`);
}

async function sync(root: string, ...args: string[]) {
  const result = await runCli(root, ['sync', 'article.md', '--json', '--content-id', 'story', '--binding-dir', 'bindings', ...args]);
  return { ...result, receipt: result.stdout ? JSON.parse(result.stdout) : null };
}

test('read-only recovery confirms a lost update response only for the submitted version', async () => {
  const draft = { media_id: 'original', content: { news_item: [
    { title: 'Neighbor', content: '<p>Other article</p>' }, { title: 'Previous', content: '<p>Previous article</p>' },
  ] } };
  await withDraftEndpoint((route, body, res) => {
    if (route === 'draft/batchget') res.end(JSON.stringify({ item: [draft] }));
    else if (route === 'draft/update') {
      const change = JSON.parse(body);
      expect([change.media_id, change.index]).toEqual(['original', 1]);
      draft.content.news_item[1] = change.articles;
      res.destroy();
    } else res.writeHead(404).end();
  }, async (root, calls) => {
    writePost(root);
    const adopted = await sync(root, '--bind-draft', 'original', '--draft-index', '1');
    const expected = ['--expected-revision', adopted.receipt.binding.revision];
    const written = await sync(root, ...expected, '--force');
    expect(written.receipt.status).toBe('uncertain');
    const pendingVersion = written.receipt.binding.version;
    const beforeRecovery = calls.length;
    writePost(root, 'Different version');
    const stale = await sync(root, ...expected, '--reconcile');
    expect(stale.receipt?.diagnostics[0].code, stale.stderr).toBe('BINDING_RECOVERY_VERSION_MISMATCH');
    expect(calls).toHaveLength(beforeRecovery);
    writePost(root);
    const recovered = await sync(root, ...expected, '--reconcile');
    expect(recovered.receipt.binding).toMatchObject({
      state: 'current', mediaId: 'original', index: 1, confirmedVersion: pendingVersion,
    });
    expect(recovered.receipt.diagnostics[0].code).toBe('DRAFT_RECOVERED');
    expect(calls.slice(beforeRecovery)).toEqual(['token', 'draft/batchget']);
    expect(calls.filter(route => route === 'draft/update')).toHaveLength(1);
  });
}, 45000);

test('lost creation needs a known slot and rejects a different draft with the same title', async () => {
  const drafts = [{ media_id: 'wrong', content: { news_item: [{ title: 'Field notes', content: '<p>Different</p>' }] } }];
  await withDraftEndpoint((route, body, res) => {
    if (route === 'draft/batchget') res.end(JSON.stringify({ item: drafts }));
    else if (route === 'draft/add') {
      const [article] = JSON.parse(body).articles;
      expect(article.digest).toBe('');
      drafts.push({ media_id: 'right', content: { news_item: [{ ...article, digest: 'Synthetic article.' }] } });
      res.destroy();
    } else res.writeHead(404).end();
  }, async (root, calls) => {
    writePost(root);
    const manuscript = path.join(root, 'article.md');
    fs.writeFileSync(manuscript, fs.readFileSync(manuscript, 'utf8').replace('cover: cover.png', 'cover: cover.png\ndescription: ""'));
    const write = await sync(root, '--create-draft');
    const args = ['--reconcile', '--expected-revision', write.receipt.binding.revision];
    const unknown = await sync(root, ...args);
    expect(unknown.receipt?.diagnostics[0].code, unknown.stderr).toBe('BINDING_RECOVERY_SLOT_REQUIRED');
    const mismatch = await sync(root, ...args, '--bind-draft', 'wrong', '--draft-index', '0');
    expect(mismatch.receipt.diagnostics[0].code).toBe('BINDING_RECOVERY_UNVERIFIED');
    expect(mismatch.receipt.binding.state).toBe('write_pending');
    const recovered = await sync(root, ...args, '--bind-draft', 'right', '--draft-index', '0');
    expect(recovered.receipt.binding).toMatchObject({ state: 'current', mediaId: 'right', index: 0 });
    expect(calls.filter(route => route === 'draft/add')).toHaveLength(1);
    expect(calls).not.toContain('draft/update');
  });
}, 45000);

test('after a receipt file failure a new process reads back the confirmed draft', async () => {
  let article: unknown;
  await withDraftEndpoint((route, body, res) => {
    if (route === 'draft/batchget') res.end(JSON.stringify({ item: [
      { media_id: 'confirmed', content: { news_item: [article] } },
    ] }));
    else if (route === 'draft/add') {
      [article] = JSON.parse(body).articles;
      res.end('{"media_id":"confirmed"}');
    } else res.writeHead(404).end();
  }, async (root, calls) => {
    writePost(root);
    const write = await sync(root, '--create-draft', '--receipt', 'article.md');
    expect(write.code).toBe(1);
    expect(write.receipt.diagnostics.map((item: { code: string }) => item.code)).toContain('RECEIPT_OUTPUT_FAILED');
    const result = await sync(root, '--reconcile', '--expected-revision', write.receipt.binding.revision);
    expect(result.receipt?.diagnostics[0].code, result.stderr).toBe('DRAFT_RECONFIRMED');
    expect(result.receipt.binding).toMatchObject({ state: 'current', mediaId: 'confirmed' });
    expect(calls.filter(route => route === 'draft/add')).toHaveLength(1);
  });
}, 45000);

test('a lost asset response remains pending and blocks later uploads and draft writes', async () => {
  await withDraftEndpoint((_route, _body, res) => res.writeHead(404).end(), async (root, calls) => {
    writePost(root);
    const first = await sync(root, '--create-draft');
    expect(first.receipt.status).toBe('uncertain');
    expect(first.receipt.binding).toMatchObject({ state: 'write_pending', pendingStage: 'assets' });
    const again = await sync(root, '--create-draft');
    expect(again.receipt.diagnostics[0].code).toBe('BINDING_ASSET_WRITE_PENDING');
    const recover = await sync(root, '--reconcile', '--expected-revision', first.receipt.binding.revision);
    expect(recover.receipt.diagnostics[0].code).toBe('BINDING_ASSET_WRITE_PENDING');
    expect(calls).toEqual(['token', 'material/add_material']);
  }, undefined, res => res.destroy());
}, 40000);

test('final content validation restores the binding after successful asset uploads', async () => {
  let article: unknown;
  await withDraftEndpoint((route, body, res) => {
    if (route === 'media/uploadimg') {
      res.end(JSON.stringify({ url: 'https://mmbiz.qpic.cn/mmbiz_png/' + 'a'.repeat(2200) }));
    } else if (route === 'draft/add') {
      [article] = JSON.parse(body).articles;
      res.end('{"media_id":"corrected"}');
    } else if (route === 'draft/batchget') {
      res.end(JSON.stringify({ item: [{ media_id: 'corrected', content: { news_item: [article] } }] }));
    } else res.writeHead(404).end();
  }, async (root, calls) => {
    writePost(root);
    const source = path.join(root, 'article.md');
    const original = fs.readFileSync(source, 'utf8');
    fs.appendFileSync(source, '\n\n![Picture](local://cover.png)');
    fs.appendFileSync(path.join(root, 'wechat.config.yml'), '\nlimits:\n  contentBytes: 1600\n');
    const failed = await sync(root, '--create-draft');
    expect(failed.receipt).toMatchObject({ status: 'failed', stage: 'assets', nextAction: 'correct_input', binding: { state: 'unbound' } });
    expect(failed.receipt.diagnostics).toContainEqual(expect.objectContaining({ code: 'ARTICLE_CONTENT_BYTES_TOO_LARGE' }));
    expect(calls).toEqual(['token', 'media/uploadimg', 'material/add_material']);
    fs.writeFileSync(source, original);
    const corrected = await sync(root, '--create-draft');
    expect(corrected.receipt).toMatchObject({ status: 'created', draft: { mediaId: 'corrected' }, binding: { state: 'current' } });
    expect(calls.filter(route => route === 'media/uploadimg')).toHaveLength(1);
    expect(calls.filter(route => route === 'material/add_material')).toHaveLength(1);
    expect(calls.filter(route => route === 'draft/add')).toHaveLength(1);
  });
}, 40000);

test('a fresh process recovers an identical recorded preview after receipt delivery fails', async () => {
  await withDraftEndpoint((_route, _body, res) => res.writeHead(404).end(), async (root, calls) => {
    writePost(root);
    const args = ['--dry-run', '--preview-output', 'preview.html'];
    const first = await sync(root, ...args, '--receipt', 'article.md');
    expect(first.code).toBe(1);
    expect(first.receipt.diagnostics.map((item: { code: string }) => item.code)).toContain('RECEIPT_OUTPUT_FAILED');
    const preview = first.receipt.binding.preview;
    const recovered = await sync(root, ...args);
    expect(recovered.code, recovered.stderr).toBe(0);
    expect(recovered.receipt.binding.preview).toEqual(preview);
    fs.writeFileSync(path.join(root, 'preview.html'), '<p>Someone else edited this file.</p>');
    const changed = await sync(root, ...args);
    expect(changed.receipt.diagnostics[0].code).toBe('BINDING_PREVIEW_FAILED');
    expect(fs.readFileSync(path.join(root, 'preview.html'), 'utf8')).toContain('Someone else edited');
    expect(calls).toEqual([]);
  });
}, 40000);

test.skipIf(process.platform === 'win32')('preview recovery rejects a FIFO without waiting for a writer', async () => {
  await withDraftEndpoint((_route, _body, res) => res.writeHead(404).end(), async (root, calls) => {
    writePost(root);
    const args = ['sync', 'article.md', '--json', '--content-id', 'story', '--binding-dir', 'bindings',
      '--dry-run', '--preview-output', 'preview.html'];
    const first = await runCli(root, args);
    expect(first.code, first.stderr).toBe(0);
    const output = path.join(root, 'preview.html');
    fs.unlinkSync(output);
    execFileSync('mkfifo', [output]);
    let timeout: ReturnType<typeof setTimeout> | undefined;
    try {
      const recovery = await runCli(root, args, '', false, child => {
        timeout = setTimeout(() => child.kill('SIGKILL'), 5000);
      });
      expect(recovery.code, 'recovery must return without waiting for the FIFO').toBe(1);
      expect(JSON.parse(recovery.stdout).diagnostics[0].code).toBe('BINDING_PREVIEW_FAILED');
      expect(fs.lstatSync(output).isFIFO()).toBe(true);
      expect(calls).toEqual([]);
    } finally { clearTimeout(timeout); }
  });
}, 30000);

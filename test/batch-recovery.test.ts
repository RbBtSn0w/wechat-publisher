import fs from 'node:fs';
import path from 'node:path';
import type { ChildProcess } from 'node:child_process';
import { expect, test } from 'vitest';
import { runCli, withDraftEndpoint } from './helpers/receipt-cli';

const fixtures = path.resolve(__dirname, '../docs/fixtures/publish-dir-result-v1/input');
const args = ['publish-dir', 'drafts', '--all', '--checkpoint', 'checkpoint'];

test('batch content validation records confirmed asset replies and blocks only for input correction', async () => {
  await withDraftEndpoint((route, _body, res) => {
    if (route === 'media/uploadimg') res.end(JSON.stringify({ url: 'https://mmbiz.qpic.cn/mmbiz_png/' + 'a'.repeat(2200) }));
    else if (route === 'draft/add') res.end('{"media_id":"confirmed-first"}');
    else res.writeHead(404).end();
  }, async (root, calls) => {
    const input = path.join(root, 'drafts', 'draft-2');
    fs.mkdirSync(input, { recursive: true });
    fs.cpSync(path.join(fixtures, 'draft-1'), path.join(root, 'drafts', 'draft-1'), { recursive: true });
    fs.copyFileSync(path.resolve(__dirname, '../docs/fixtures/sync-result-v1/cover.png'), path.join(input, 'cover.png'));
    fs.writeFileSync(path.join(input, 'draft.json'), JSON.stringify({ articles: [{ title: 'Synthetic article',
      content: '<p>Text</p><img src="local://cover.png">', thumb_media_id: 'existing-cover' }] }));
    fs.appendFileSync(path.join(root, 'wechat.config.yml'), '\nlimits:\n  contentBytes: 1600\n');

    const result = await runCli(root, args);
    expect(result.code, result.stderr).toBe(1);
    const receipt = JSON.parse(result.stdout);
    expect(receipt.status).toBe('partial');
    expect(receipt.items[0]).toMatchObject({ status: 'created', draft: { mediaId: 'confirmed-first' } });
    expect(receipt.items[1]).toMatchObject({ status: 'failed', stage: 'assets', nextAction: 'correct_input' });
    expect(receipt.items[1].diagnostics).toContainEqual(expect.objectContaining({ code: 'ARTICLE_CONTENT_BYTES_TOO_LARGE' }));
    const checkpoint = JSON.parse(fs.readFileSync(path.join(root, 'checkpoint', 'batch-state.json'), 'utf8'));
    expect(checkpoint.items).toEqual(receipt.items);
    const resumed = JSON.parse((await runCli(root, [...args, '--resume'])).stdout);
    expect(resumed.items).toEqual(receipt.items);
    expect(resumed.diagnostics[0].code).toBe('BATCH_INPUT_CORRECTION_REQUIRED');
    expect(calls).toEqual(['token', 'draft/add', 'media/uploadimg']);
  });
}, 30000);

test('a checkpoint cannot be inside a selected draft reached through a symlink', async () => {
  await withDraftEndpoint((_route, _body, res) => res.end('{"media_id":"unexpected-write"}'), async (root, calls) => {
    const inputs = path.join(root, 'drafts');
    const linked = path.join(root, 'outside');
    fs.mkdirSync(inputs);
    fs.cpSync(path.join(fixtures, 'draft-1'), linked, { recursive: true });
    fs.symlinkSync(linked, path.join(inputs, 'linked-draft'), 'dir');
    const result = await runCli(root, ['publish-dir', 'drafts', '--all', '--checkpoint', linked]);
    expect(JSON.parse(result.stdout).diagnostics).toContainEqual(expect.objectContaining({ code: 'BATCH_CHECKPOINT_LOCATION' }));
    expect(result.code).toBe(1);
    expect(calls).toEqual([]);
    expect(fs.readdirSync(linked).filter(name => name.endsWith('.json'))).toEqual(['draft.json']);
  });
}, 30000);

test('blank reconciliation arguments cannot fall through to live publishing', async () => {
  await withDraftEndpoint((_route, _body, res) => res.end('{"media_id":"unexpected-write"}'), async (root, calls) => {
    fs.cpSync(path.join(fixtures, 'draft-1'), path.join(root, 'draft'), { recursive: true });
    for (const options of [
      ['--reconcile-item', '', '--media-id', ''],
      ['--json', '--reconcile-item', '', '--media-id', ''],
      ['--checkpoint', 'checkpoint', '--reconcile-item', '  ', '--media-id', '  '],
      ['--checkpoint', 'checkpoint', '--reconcile-item', '.'],
      ['--checkpoint', '', '--reconcile-item', '.', '--media-id', 'media-1'],
    ]) {
      const result = await runCli(root, ['publish-dir', 'draft', ...options]);
      expect(result.code, result.stdout).toBe(1);
      expect(JSON.parse(result.stdout).diagnostics[0].code).toBe('BATCH_CHECKPOINT_OPTIONS');
      expect(calls).toEqual([]);
    }
    expect(fs.existsSync(path.join(root, 'checkpoint'))).toBe(false);
  });
}, 40000);

test('a partial batch resumes after its confirmed draft without creating it again', async () => {
  const submitted: string[] = [];
  let child!: ChildProcess;
  await withDraftEndpoint((route, body, res) => {
    if (route !== 'draft/add') { res.writeHead(404).end(); return; }
    const { title } = JSON.parse(body).articles[0];
    submitted.push(title);
    if (submitted.length === 1) {
      child.kill('SIGINT');
      setTimeout(() => res.end(JSON.stringify({ media_id: 'media-' + title })), 80);
    } else res.end(JSON.stringify({ media_id: 'media-' + title }));
  }, async root => {
    fs.cpSync(fixtures, path.join(root, 'drafts'), { recursive: true });
    const first = await runCli(root, args, '', false, process => { child = process; });
    expect(first.stdout && JSON.parse(first.stdout).items.map((item: { status: string }) => item.status), first.stderr)
      .toEqual(['created', 'unattempted', 'unattempted']);
    const second = path.join(root, 'drafts', 'draft-2', 'draft.json');
    const original = fs.readFileSync(second);
    fs.writeFileSync(second, '{');
    const invalid = await runCli(root, [...args, '--resume']);
    expect(invalid.code, invalid.stderr).toBe(1);
    const invalidReceipt = JSON.parse(invalid.stdout);
    expect(invalidReceipt.items).toEqual([]);
    expect(invalidReceipt.diagnostics).toContainEqual(expect.objectContaining({ code: 'DRAFT_JSON_INVALID' }));
    expect(submitted).toEqual(['draft-1']);
    fs.writeFileSync(second, original);
    const resumed = await runCli(root, [...args, '--resume']);
    expect(resumed.code, resumed.stderr).toBe(0);
    expect(JSON.parse(resumed.stdout).items.map((item: { draft: { mediaId: string } }) => item.draft.mediaId))
      .toEqual(['media-draft-1', 'media-draft-2', 'media-draft-10']);
    expect(submitted).toEqual(['draft-1', 'draft-2', 'draft-10']);
  });
}, 40000);

test('an unknown partial batch is recoverable from its checkpoint even if receipt delivery fails', async () => {
  const submitted: string[] = [];
  let remoteDrafts: unknown[] = [];
  let rejectLookup = false;
  await withDraftEndpoint((route, body, res) => {
    if (route === 'draft/batchget') {
      res.end(JSON.stringify(rejectLookup ? { errcode: 40007 } : { item: remoteDrafts }));
      return;
    }
    if (route !== 'draft/add') { res.writeHead(404).end(); return; }
    const { articles } = JSON.parse(body);
    const { title } = articles[0];
    submitted.push(title);
    if (submitted.length === 2) {
      remoteDrafts = [
        { media_id: 'different', content: { news_item: [{ ...articles[0], content: '<p>Different</p>' }] } },
        { media_id: 'media-' + title, content: { news_item: articles } },
      ];
      res.destroy();
    }
    else res.end(JSON.stringify({ media_id: 'media-' + title }));
  }, async (root, calls) => {
    fs.cpSync(fixtures, path.join(root, 'drafts'), { recursive: true });
    fs.writeFileSync(path.join(root, 'occupied.json'), 'keep');
    const first = await runCli(root, [...args, '--receipt', 'occupied.json']);
    expect(first.stdout && JSON.parse(first.stdout).status, first.stderr).toBe('partial');
    const before = [...calls];
    const checkpoint = path.join(root, 'checkpoint', 'batch-state.json');
    const saved = fs.readFileSync(checkpoint, 'utf8');
    const malformed = JSON.parse(saved);
    malformed.items[1].status = ['uncertain'];
    fs.writeFileSync(checkpoint, JSON.stringify(malformed));
    try {
      const invalid = await runCli(root, [...args, '--resume']);
      expect(invalid.code, invalid.stderr).toBe(1);
      expect(JSON.parse(invalid.stdout).diagnostics[0].code).toBe('BATCH_CHECKPOINT_INVALID');
      expect(calls).toEqual(before);
    } finally { fs.writeFileSync(checkpoint, saved); }
    const resumed = await runCli(root, [...args, '--resume']);
    expect(resumed.code).toBe(1);
    const receipt = JSON.parse(resumed.stdout);
    expect(receipt.items.map((item: { status: string }) => item.status)).toEqual(['created', 'uncertain', 'unattempted']);
    expect(receipt.diagnostics[0].code).toBe('BATCH_WRITE_PENDING');
    expect(calls).toEqual(before);
    expect(submitted).toEqual(['draft-1', 'draft-2']);
    const file = path.join(root, 'drafts', 'draft-2', 'draft.json');
    const original = fs.readFileSync(file);
    fs.appendFileSync(file, '\n');
    const changed = await runCli(root, [...args, '--resume']);
    expect(JSON.parse(changed.stdout).diagnostics[0].code).toBe('BATCH_CHECKPOINT_CONFLICT');
    expect(calls).toEqual(before);
    fs.writeFileSync(file, original);
    const recover = [...args, '--reconcile-item', 'draft-2', '--media-id'];
    rejectLookup = true;
    const rejected = JSON.parse((await runCli(root, [...recover, 'media-draft-2'])).stdout);
    expect(rejected.items.map((item: { status: string }) => item.status)).toEqual(['created', 'uncertain', 'unattempted']);
    expect(rejected.diagnostics[0].code).toBe('WECHAT_REJECTED');
    rejectLookup = false;
    const mismatch = await runCli(root, [...recover, 'different']);
    expect(JSON.parse(mismatch.stdout).diagnostics[0].code).toBe('BATCH_RECOVERY_UNVERIFIED');
    const matched = await runCli(root, [...recover, 'media-draft-2']);
    expect(JSON.parse(matched.stdout).items.map((item: { status: string }) => item.status))
      .toEqual(['created', 'created', 'unattempted']);
    expect(JSON.parse(matched.stdout).nextAction).toBe('review_batch');
    expect(calls.filter(route => route === 'draft/add')).toHaveLength(2);
    const completed = await runCli(root, [...args, '--resume']);
    expect(completed.code).toBe(0);
    expect(submitted).toEqual(['draft-1', 'draft-2', 'draft-10']);
  });
}, 40000);

test('a process killed during dispatch leaves an unknown item in the batch checkpoint', async () => {
  let child!: ChildProcess;
  await withDraftEndpoint((route, _body, res) => {
    if (route !== 'draft/add') { res.writeHead(404).end(); return; }
    child.kill('SIGKILL');
    res.destroy();
  }, async (root, calls) => {
    fs.cpSync(fixtures, path.join(root, 'drafts'), { recursive: true });
    const killed = await runCli(root, args, '', false, process => { child = process; });
    expect(killed.stdout).toBe('');
    expect(killed.code).toBeNull();
    const locked = await runCli(root, [...args, '--resume']);
    expect(JSON.parse(locked.stdout).diagnostics[0].code).toBe('BATCH_CHECKPOINT_BUSY');
    fs.rmdirSync(path.join(root, 'checkpoint', '.lock'));
    const inspected = await runCli(root, [...args, '--resume']);
    expect(JSON.parse(inspected.stdout).items.map((item: { status: string }) => item.status))
      .toEqual(['uncertain', 'unattempted', 'unattempted']);
    expect(calls).toEqual(['token', 'draft/add']);
  });
}, 40000);

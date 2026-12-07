import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { expect, test } from 'vitest';
import { runCli, withDraftEndpoint } from './helpers/receipt-cli';

const fixtures = path.resolve(__dirname, '../docs/fixtures/sync-result-v1');
const manuscript = fs.readFileSync(path.join(fixtures, 'article.md'));
const validPng = fs.readFileSync(path.join(fixtures, 'cover.png'));
const hash = createHash('sha256').update(manuscript).digest('hex');

test.each(['created', 'updated', 'cancelled', 'rejected', 'uncertain', 'preflight_failed', 'validated'])(
  'sync CLI reports %s and performs the same requests in both modes', async outcome => {
    const duplicate = outcome === 'updated' || outcome === 'cancelled';
    await withDraftEndpoint((route, body, res) => {
      if (route === 'draft/batchget') res.end(JSON.stringify({ item: duplicate ? [
        { media_id: 'synthetic-draft', content: { news_item: [{ title: 'Other' }, { title: 'Synthetic field notes' }] } },
      ] : [] }));
      else if (route === 'draft/update') {
        const data = JSON.parse(body);
        expect([data.media_id, data.index]).toEqual(['synthetic-draft', 1]);
        res.end('{"errcode":0}');
      } else if (route === 'draft/add' && outcome === 'rejected') res.end('{"errcode":40007,"errmsg":"ephemeral-test-token"}');
      else if (route === 'draft/add' && outcome === 'uncertain') res.destroy();
      else if (route === 'draft/add') res.end('{"media_id":"synthetic-draft"}');
      else res.writeHead(404).end();
    }, async (root, calls) => {
      fs.writeFileSync(path.join(root, 'article.md'), manuscript);
      if (outcome !== 'preflight_failed') fs.writeFileSync(path.join(root, 'cover.png'), validPng);
      const args = ['sync', 'article.md', ...(outcome === 'validated' ? ['--dry-run'] : [])];
      const input = outcome === 'updated' ? 'y\n' : 'n\n';
      const human = await runCli(root, args, input);
      const humanCalls = calls.splice(0);
      // Cold caches in both runs make asset uploads comparable as well.
      expect(fs.existsSync(path.join(root, 'wechat-publisher'))).toBe(false);
      fs.rmSync(path.join(root, '.xdg-cache'), { force: true, recursive: true });
      fs.rmSync(path.join(root, '.xdg-state'), { force: true, recursive: true });
      const result = await runCli(root, [...args, '--json'], input);
      expect(fs.existsSync(path.join(root, 'wechat-publisher'))).toBe(false);
      expect(result.stderr + result.stdout).not.toMatch(/ephemeral-test-(secret|token)/);
      const item = JSON.parse(result.stdout);
      expect(item).toMatchObject({ schemaVersion: 1, status: outcome, account: 'synthetic-account',
        source: { path: path.join(root, 'article.md'), sha256: hash } });
      const expected = JSON.parse(fs.readFileSync(path.join(fixtures, outcome + '.json'), 'utf8'));
      expected.source.path = path.join(root, 'article.md');
      expect(item).toEqual(expected);
      expect(calls).toEqual(humanCalls);
      expect(result.code).toBe(human.code);
      if (outcome === 'cancelled') expect(calls).toEqual(['token', 'draft/batchget']);
      else if (['preflight_failed', 'validated'].includes(outcome)) expect(calls).toEqual([]);
      else expect(calls).toEqual(['token', 'draft/batchget', 'material/add_material', duplicate ? 'draft/update' : 'draft/add']);
    });
  }, 30000);

test.each(['saved', 'occupied', 'stdout'])('sync preserves a confirmed write when delivering its receipt (%s)', async delivery => {
  await withDraftEndpoint((route, _body, res) => {
    if (route === 'draft/batchget') res.end('{"item":[]}');
    else if (route === 'draft/add') res.end('{"media_id":"synthetic-draft"}');
    else res.writeHead(404).end();
  }, async (root, calls) => {
    fs.writeFileSync(path.join(root, 'article.md'), manuscript);
    fs.writeFileSync(path.join(root, 'cover.png'), validPng);
    const file = delivery === 'occupied' ? 'article.md' : 'receipt.json';
    const cli = await runCli(root, ['sync', 'article.md', '--json', '--receipt', file], '', delivery === 'stdout');
    const text = delivery === 'stdout' ? cli.stderr.trim().split('\n').at(-1)! : cli.stdout;
    const receipt = JSON.parse(text);
    expect(receipt).toMatchObject({ status: 'created', draft: { mediaId: 'synthetic-draft', index: 0 } });
    expect(cli.code).toBe(delivery === 'saved' ? 0 : 1);
    expect(fs.readFileSync(path.join(root, 'article.md'))).toEqual(manuscript);
    if (delivery !== 'occupied') expect(JSON.parse(fs.readFileSync(path.join(root, file), 'utf8')).draft).toEqual(receipt.draft);
    if (delivery !== 'saved') expect(receipt.diagnostics).toContainEqual(expect.objectContaining({ code: 'RECEIPT_OUTPUT_FAILED' }));
    expect(calls.filter(route => route === 'draft/add')).toHaveLength(1);
  });
}, 30000);

test('missing credentials retain the known account and exact manuscript revision before any request', async () => {
  await withDraftEndpoint((_route, _body, res) => res.writeHead(404).end(), async (root, calls) => {
    fs.writeFileSync(path.join(root, 'article.md'), manuscript);
    fs.writeFileSync(path.join(root, 'wechat.config.yml'), 'appId: synthetic-account\nassetsDir: .\n');
    const cli = await runCli(root, ['sync', 'article.md', '--json']);
    expect(cli.code).toBe(1);
    expect(JSON.parse(cli.stdout)).toMatchObject({
      account: 'synthetic-account', source: { sha256: hash }, status: 'preflight_failed', draft: null,
    });
    expect(calls).toEqual([]);
  });
}, 30000);

test('an uncertain forced update keeps its status and is never replayed', async () => {
  await withDraftEndpoint((route, _body, res) => {
    if (route === 'draft/batchget') res.end('{"item":[{"media_id":"synthetic-draft","content":{"news_item":[{"title":"Synthetic field notes"}]}}]}');
    else if (route === 'draft/update') res.destroy();
    else res.writeHead(404).end();
  }, async (root, calls) => {
    fs.writeFileSync(path.join(root, 'article.md'), manuscript);
    fs.writeFileSync(path.join(root, 'cover.png'), validPng);
    const cli = await runCli(root, ['sync', 'article.md', '--force', '--json']);
    expect(cli.code).toBe(1);
    expect(JSON.parse(cli.stdout)).toMatchObject({ status: 'uncertain', stage: 'draft', draft: null, nextAction: 'inspect_remote_draft' });
    expect(calls).toEqual(['token', 'draft/batchget', 'material/add_material', 'draft/update']);
  });
}, 30000);

test('piped overwrite confirmation leaves a standalone fallback receipt when stdout fails', async () => {
  await withDraftEndpoint((route, _body, res) => {
    if (route === 'draft/batchget') res.end('{"item":[{"media_id":"synthetic-draft","content":{"news_item":[{"title":"Synthetic field notes"}]}}]}');
    else if (route === 'draft/update') res.end('{"errcode":0}');
    else res.writeHead(404).end();
  }, async (root, calls) => {
    fs.writeFileSync(path.join(root, 'article.md'), manuscript);
    fs.writeFileSync(path.join(root, 'cover.png'), validPng);
    const cli = await runCli(root, ['sync', 'article.md', '--json'], 'y\n', true);
    expect(cli.code).toBe(1);
    expect(cli.stderr).toContain('Overwrite?');
    const lastLine = cli.stderr.trimEnd().split('\n').at(-1)!;
    expect(JSON.parse(lastLine)).toMatchObject({
      status: 'updated', draft: { mediaId: 'synthetic-draft', index: 0 },
      diagnostics: expect.arrayContaining([expect.objectContaining({ code: 'RECEIPT_OUTPUT_FAILED' })]),
    });
    expect(calls).toEqual(['token', 'draft/batchget', 'material/add_material', 'draft/update']);
  });
}, 30000);

import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import type { ChildProcess } from 'node:child_process';
import { expect, test } from 'vitest';
import { runCli, withDraftEndpoint } from './helpers/receipt-cli';

const fixtures = path.resolve(__dirname, '../docs/fixtures/publish-dir-result-v1');
const names = ['draft-1', 'draft-2', 'draft-10'];
const copyInputs = (root: string) => fs.cpSync(path.join(fixtures, 'input'), path.join(root, 'drafts'), { recursive: true });

function expectedFixture(root: string, scenario: string) {
  const expected = JSON.parse(fs.readFileSync(path.join(fixtures, scenario + '.json'), 'utf8'));
  for (const item of expected.items) {
    item.directory = item.directory.replace('/workspace', root);
    item.source.path = item.source.path.replace('/workspace', root);
    expect(item.source.sha256).toBe(createHash('sha256').update(fs.readFileSync(item.source.path)).digest('hex'));
  }
  return expected;
}

test.each(['completed', 'validated', 'preflight', 'partial', 'uncertain', 'single'])(
  'directory CLI matches the public %s fixture and human request counts', async scenario => {
    const submitted: string[] = [];
    await withDraftEndpoint((route, body, res) => {
      if (route !== 'draft/add') { res.writeHead(404).end(); return; }
      const name = JSON.parse(body).articles[0].title;
      submitted.push(name);
      if (name === 'draft-2' && scenario === 'partial') res.end('{"errcode":40007,"errmsg":"ephemeral-test-secret"}');
      else if (name === 'draft-2' && scenario === 'uncertain') res.destroy();
      else res.end(JSON.stringify({ media_id: 'media-' + name }));
    }, async (root, calls) => {
      copyInputs(root);
      if (scenario === 'preflight') fs.writeFileSync(path.join(root, 'drafts', names[1], 'draft.json'), '{"articles":[]}\n');
      const single = scenario === 'single';
      const args = ['publish-dir', single ? 'drafts/draft-1' : 'drafts', ...(single ? [] : ['--all']),
        ...(scenario === 'validated' ? ['--dry-run'] : [])];
      const human = await runCli(root, args);
      const humanCalls = calls.splice(0);
      submitted.length = 0;
      const machine = await runCli(root, [...args, '--json']);
      expect(machine.stderr + machine.stdout).not.toMatch(/ephemeral-test-(secret|token)/);
      const receipt = JSON.parse(machine.stdout);
      const expected = expectedFixture(root, scenario);
      expect(receipt).toEqual(expected);
      expect(machine.code).toBe(human.code);
      expect(calls).toEqual(humanCalls);
      if (['validated', 'preflight'].includes(scenario)) expect(calls).toEqual([]);
      else {
        const writes = single ? names.slice(0, 1) : scenario === 'completed' ? names : names.slice(0, 2);
        expect(submitted).toEqual(writes);
        expect(calls).toEqual(['token', ...writes.map(() => 'draft/add')]);
      }
    });
  }, 30000);

test.each(['existing', 'stdout', 'inside-batch', 'inside-item'])('receipt output failure preserves all refs (%s)', async sink => {
  await withDraftEndpoint((route, body, res) => {
    if (route === 'draft/add') res.end(JSON.stringify({ media_id: 'media-' + JSON.parse(body).articles[0].title }));
    else res.writeHead(404).end();
  }, async (root, calls) => {
    copyInputs(root);
    const file = sink === 'inside-batch' ? 'drafts/receipt.json' : sink === 'inside-item' ? 'drafts/draft-1/receipt.json' : 'receipt.json';
    if (sink === 'existing') fs.writeFileSync(path.join(root, file), 'keep');
    const cli = await runCli(root, ['publish-dir', 'drafts', '--all', '--receipt', file], '', sink === 'stdout');
    expect(cli.code).toBe(1);
    const receipt = JSON.parse(sink === 'stdout' ? cli.stderr.trim().split('\n').at(-1)! : cli.stdout);
    expect(receipt.status).toBe('completed');
    expect(receipt.items.map((i: any) => i.draft.mediaId)).toEqual(names.map(n => 'media-' + n));
    expect(receipt.diagnostics).toContainEqual(expect.objectContaining({ code: 'RECEIPT_OUTPUT_FAILED' }));
    expect(calls).toEqual(['token', 'draft/add', 'draft/add', 'draft/add']);
    if (sink === 'existing') expect(receipt).toEqual(expectedFixture(root, 'receipt-error'));
    if (sink === 'existing') expect(fs.readFileSync(path.join(root, file), 'utf8')).toBe('keep');
    if (sink.startsWith('inside-')) expect(fs.existsSync(path.join(root, file))).toBe(false);
  });
}, 30000);

test('SIGINT during creation preserves its acknowledgement and stops before the next write', async () => {
  let child: ChildProcess;
  await withDraftEndpoint((route, _body, res) => {
    if (route !== 'draft/add') { res.writeHead(404).end(); return; }
    child.kill('SIGINT');
    setTimeout(() => res.end('{"media_id":"confirmed-before-stop"}'), 80);
  }, async (root, calls) => {
    copyInputs(root);
    const cli = await runCli(root, ['publish-dir', 'drafts', '--all', '--json'], '', false, process => { child = process; });
    expect(cli.code).toBe(1);
    const result = JSON.parse(cli.stdout);
    expect(result).toMatchObject({ status: 'partial', diagnostics: [{ code: 'BATCH_INTERRUPTED' }] });
    expect(result.items.map((item: any) => item.status)).toEqual(['created', 'unattempted', 'unattempted']);
    expect(result).toEqual(expectedFixture(root, 'interrupted'));
    expect(calls).toEqual(['token', 'draft/add']);
  });
}, 30000);

test('SIGTERM while obtaining a token dispatches zero draft writes', async () => {
  let child: ChildProcess;
  await withDraftEndpoint((_route, _body, res) => res.writeHead(500).end(), async (root, calls) => {
    copyInputs(root);
    const cli = await runCli(root, ['publish-dir', 'drafts', '--all', '--json'], '', false, process => { child = process; });
    expect(cli.code).toBe(1);
    const outcome = JSON.parse(cli.stdout);
    expect(outcome.status).toBe('interrupted');
    expect(outcome.items.map((item: any) => item.status)).toEqual(names.map(() => 'unattempted'));
    expect(calls).toEqual(['token']);
  }, res => {
    child.kill('SIGTERM');
    setTimeout(() => res.end('{"access_token":"ephemeral-test-token","expires_in":1800}'), 80);
  });
}, 30000);

test('a changed local image stops before its upload and retains the preflight revision', async () => {
  let cover: string;
  const original = fs.readFileSync(path.resolve(fixtures, '../sync-result-v1/cover.png'));
  await withDraftEndpoint((route, body, res) => {
    if (route !== 'draft/add') { res.writeHead(404).end(); return; }
    fs.writeFileSync(cover, Buffer.concat([original, Buffer.from('changed')]));
    res.end(JSON.stringify({ media_id: 'media-' + JSON.parse(body).articles[0].title }));
  }, async (root, calls) => {
    copyInputs(root);
    const dir = path.join(root, 'drafts', names[1]);
    cover = path.join(dir, 'cover.png');
    fs.writeFileSync(cover, original);
    const file = path.join(dir, 'draft.json');
    const changed = fs.readFileSync(file, 'utf8').replace('synthetic-cover', 'local://cover.png');
    fs.writeFileSync(file, changed);
    const cli = await runCli(root, ['publish-dir', 'drafts', '--all', '--json']);
    const receipt = JSON.parse(cli.stdout);
    expect(cli.code).toBe(1);
    expect(receipt.items.map((item: any) => item.status)).toEqual(['created', 'failed', 'unattempted']);
    expect(receipt.items[1]).toMatchObject({ stage: 'assets', source: { resources: [
      { path: 'cover.png', sha256: createHash('sha256').update(original).digest('hex') },
    ] } });
    expect(calls).toEqual(['token', 'draft/add']);
  });
}, 30000);

test.each(['child', 'symlink'])('a receipt cannot promote an unselected %s directory into the next batch', async mode => {
  await withDraftEndpoint((route, body, res) => {
    if (route === 'draft/add') res.end(JSON.stringify({ media_id: 'media-' + JSON.parse(body).articles[0].title }));
    else res.writeHead(404).end();
  }, async (root, calls) => {
    copyInputs(root);
    const results = mode === 'child' ? path.join(root, 'drafts', 'results') : path.join(root, 'external-results');
    fs.mkdirSync(results);
    if (mode === 'symlink') fs.symlinkSync(results, path.join(root, 'drafts', 'linked-results'), 'dir');
    const file = path.join(results, 'receipt.json');
    const first = await runCli(root, ['publish-dir', 'drafts', '--all', '--receipt', file]);
    expect(first.code).toBe(1);
    const receipt = JSON.parse(first.stdout);
    expect(receipt.items.map((item: any) => item.draft.mediaId)).toEqual(names.map(name => 'media-' + name));
    expect(receipt.diagnostics).toContainEqual(expect.objectContaining({ code: 'RECEIPT_OUTPUT_FAILED' }));
    expect(fs.existsSync(file)).toBe(false);
    const next = await runCli(root, ['publish-dir', 'drafts', '--all', '--dry-run', '--json']);
    expect(next.code).toBe(0);
    expect(JSON.parse(next.stdout).items.map((item: any) => path.basename(item.directory))).toEqual(names);
    expect(calls).toEqual(['token', 'draft/add', 'draft/add', 'draft/add']);
  });
}, 30000);

test('a dotfile JSON receipt cannot change the next batch inputs', async () => {
  await withDraftEndpoint((_route, _body, res) => res.writeHead(404).end(), async (root, calls) => {
    copyInputs(root);
    const args = ['publish-dir', 'drafts', '--all', '--dry-run'];
    const first = await runCli(root, [...args, '--receipt', 'drafts/.json']);
    expect(first.code).toBe(1);
    expect(JSON.parse(first.stdout).diagnostics).toContainEqual(expect.objectContaining({ code: 'RECEIPT_OUTPUT_FAILED' }));
    expect(fs.existsSync(path.join(root, 'drafts', '.json'))).toBe(false);

    const next = await runCli(root, [...args, '--json']);
    expect(next.code).toBe(0);
    expect(JSON.parse(next.stdout).items.map((item: { directory: string }) => path.basename(item.directory))).toEqual(names);
    expect(calls).toEqual([]);
  });
}, 30000);

test('a JSON receipt can be saved below the depth used for directory discovery', async () => {
  await withDraftEndpoint((_route, _body, res) => res.writeHead(404).end(), async (root, calls) => {
    copyInputs(root);
    const receipts = path.join(root, 'drafts', 'results', 'archived');
    fs.mkdirSync(receipts, { recursive: true });
    const file = path.join(receipts, 'receipt.json');
    const cli = await runCli(root, ['publish-dir', 'drafts', '--all', '--dry-run', '--receipt', file]);
    expect(cli.code).toBe(0);
    expect(JSON.parse(fs.readFileSync(file, 'utf8'))).toEqual(JSON.parse(cli.stdout));
    expect(calls).toEqual([]);
  });
}, 30000);

test.each(['empty', 'invalid-json', 'warning', 'strict-warning', 'placeholder'])(
  'machine receipts retain safe input diagnostics (%s)', async scenario => {
    await withDraftEndpoint((_route, _body, res) => res.writeHead(404).end(), async (root, calls) => {
      copyInputs(root);
      const file = path.join(root, 'drafts', names[0], 'draft.json');
      const payload = JSON.parse(fs.readFileSync(file, 'utf8'));
      payload.articles[0].content = '<p>ephemeral-test-secret ' + (scenario === 'placeholder' ? '[TODO]' : '[TBD]') + '</p>';
      const text = scenario === 'empty' ? '{"articles":[]}' : scenario === 'invalid-json' ? '{ephemeral-test-secret}' : JSON.stringify(payload);
      fs.writeFileSync(file, text);
      const cli = await runCli(root, ['publish-dir', 'drafts/draft-1', '--dry-run', '--json', ...(scenario === 'strict-warning' ? ['--strict'] : [])]);
      expect(cli.stdout + cli.stderr).not.toContain('ephemeral-test-secret');
      const item = JSON.parse(cli.stdout).items[0];
      expect(cli.code).toBe(scenario === 'warning' ? 0 : 1);
      if (scenario === 'empty') expect(item.diagnostics).toContainEqual(expect.objectContaining({ code: 'DRAFT_PAYLOAD_INVALID', message: 'Draft payload.articles must be a non-empty array.' }));
      else if (scenario === 'invalid-json') expect(item.diagnostics).toContainEqual(expect.objectContaining({ code: 'DRAFT_JSON_INVALID', message: 'Correct the JSON syntax in the draft payload.' }));
      else expect(item.diagnostics).toContainEqual(expect.objectContaining({
        code: 'ARTICLE_PREFLIGHT', severity: scenario === 'placeholder' ? 'error' : 'warning',
        line: 1, message: expect.stringMatching(scenario === 'placeholder' ? /article 1.*TODO/i : /article 1.*TBD/i),
      }));
      expect(calls).toEqual([]);
    });
  }, 30000);

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { execFileSync, spawnSync } = require('node:child_process');

const [packageRoot, fixtures] = process.argv.slice(2);
const publisher = require(packageRoot);
const cli = path.join(packageRoot, 'dist', 'bin', 'wechat-pub.js');
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAACXBIWXMAAAPoAAAD6AG1e1JrAAAADklEQVQImWP4DwYMEAoAU7oL9W/sIDEAAAAASUVORK5CYII=', 'base64');
fs.mkdirSync(fixtures);
fs.writeFileSync(path.join(fixtures, 'image.png'), png);

const body = [
  '# Installed package',
  '',
  '**Package bold**',
  '',
  '[Official article](https://mp.weixin.qq.com/s/package-smoke)',
  '',
  '[External reference](https://example.test/reference)',
  '',
  '```typescript',
  'console.log("<script>hello world</script>");',
  '```',
].join('\n');
const markdown = body + '\n\n![Portable image](local://image.png)';
const source = path.join(fixtures, 'post.md');
const output = path.join(fixtures, 'export result.html');
fs.writeFileSync(source, '---\ntitle: Installed package\narticle_type: newspic\n---\n' + markdown);

function verifyRendered(html) {
  assert.match(html, /<strong\b[^>]*>Package bold<\/strong>/);
  assert.match(html, /<pre\b[\s\S]*<code\b/);
  assert.match(html, /white-space:\s*pre/);
  const code = html.match(/<pre\b[\s\S]*?<\/pre>/)?.[0];
  assert.ok(code, 'Rendered output has no code block');
  assert.match(code, /<span\b[^>]*style="[^"]*color:/);
  assert.match(html, /&lt;script&gt;hello world&lt;\/script&gt;/);
  assert.doesNotMatch(html, /<script\b/);
}

(async () => {
  const syncFixtures = path.join(packageRoot, 'docs', 'fixtures', 'sync-result-v1');
  const syncRoot = path.join(fixtures, 'sync');
  fs.mkdirSync(syncRoot);
  for (const name of ['article.md', 'cover.png']) fs.copyFileSync(path.join(syncFixtures, name), path.join(syncRoot, name));
  fs.writeFileSync(path.join(syncRoot, 'wechat.config.yml'), 'appId: synthetic-account\nassetsDir: .\n');
  const validated = spawnSync(process.execPath, [cli, 'sync', 'article.md', '--dry-run', '--receipt', 'receipt.json'], {
    cwd: syncRoot, encoding: 'utf8', env: { PATH: process.env.PATH },
  });
  assert.equal(validated.status, 0, validated.stderr);
  const expectedSync = JSON.parse(fs.readFileSync(path.join(syncFixtures, 'validated.json'), 'utf8'));
  expectedSync.source.path = path.join(fs.realpathSync(syncRoot), 'article.md');
  assert.deepEqual(JSON.parse(validated.stdout), expectedSync);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(syncRoot, 'receipt.json'), 'utf8')), expectedSync);

  const batchFixtures = path.join(packageRoot, 'docs', 'fixtures', 'publish-dir-result-v1');
  fs.cpSync(path.join(batchFixtures, 'input'), path.join(syncRoot, 'drafts'), { recursive: true });
  const batch = spawnSync(process.execPath, [cli, 'publish-dir', 'drafts', '--all', '--dry-run', '--json'], {
    cwd: syncRoot, encoding: 'utf8', env: { PATH: process.env.PATH },
  });
  assert.equal(batch.status, 0, batch.stderr);
  const expectedBatch = JSON.parse(fs.readFileSync(path.join(batchFixtures, 'validated.json'), 'utf8'));
  for (const item of expectedBatch.items) {
    item.directory = item.directory.replace('/workspace', fs.realpathSync(syncRoot));
    item.source.path = item.source.path.replace('/workspace', fs.realpathSync(syncRoot));
  }
  assert.deepEqual(JSON.parse(batch.stdout), expectedBatch);

  const formulaDirectory = path.join(fixtures, 'formulas');
  const rendered = await publisher.renderMarkdownToWechat(body + '\n\n$\\frac{13}{29}$', {
    renderMermaid: false, footnoteLinks: false, macCodeBlock: true,
    services: { formulaRenderer: new publisher.FormulaRenderer(formulaDirectory) },
  });
  verifyRendered(rendered.html);
  assert.equal(rendered.stats.formulas, 1);
  const formula = rendered.images.find(image => image.startsWith(formulaDirectory));
  assert.ok(formula, 'Packed SDK did not return its generated formula');
  assert.ok(fs.readFileSync(formula).subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex')));

  const processed = await publisher.processPostWithReport(source, {
    appId: '', appSecret: '', postsDir: '_posts', assetsDir: fixtures, style: 'tech', siteUrl: '',
  });
  verifyRendered(processed.post.contentHtml);
  assert.ok(processed.post.contentHtml.includes('#07c160'), 'Legacy publisher theme was lost');
  assert.ok(!processed.post.contentHtml.includes('wechat-publisher.invalid/resource/'));

  execFileSync(process.execPath, [cli, 'export', source, '--output', output, '--strict'], { stdio: 'inherit' });
  const html = fs.readFileSync(output, 'utf8');
  verifyRendered(html);
  assert.match(html, /<a\b[^>]*href="https:\/\/mp\.weixin\.qq\.com\/s\/package-smoke"/);
  assert.doesNotMatch(html, /<a\b[^>]*href="https:\/\/example\.test/);
  assert.ok(html.includes('External reference'));
  const embedded = html.match(/src="data:image\/png;base64,([^"]+)"/);
  assert.ok(embedded, 'Installed export did not inline local media');
  assert.ok(Buffer.from(embedded[1], 'base64').equals(png), 'Exported image bytes differ');
  assert.ok(!html.includes('src="local://'));

  const machine = spawnSync(process.execPath, [cli, 'export', source, '--output', output, '--json'], { encoding: 'utf8' });
  assert.equal(machine.status, 0, machine.stderr);
  const exported = JSON.parse(machine.stdout);
  assert.equal(exported.schemaVersion, 1);
  assert.equal(exported.status, 'exported');
  assert.equal(exported.source.path, source);
  assert.equal(exported.source.sha256, createHash('sha256').update(fs.readFileSync(source)).digest('hex'));
  assert.equal(exported.artifact.path, output);
  assert.equal(exported.artifact.sha256, createHash('sha256').update(fs.readFileSync(output)).digest('hex'));
  assert.match(machine.stderr, /preflight/i);
  assert.equal(exported.nextAction, 'open_preview');
  assert.deepEqual(fs.readFileSync(output, 'utf8'), html);

  const contract = path.join(packageRoot, 'docs', 'fixtures', 'export-result-v1');
  const preview = path.join(fixtures, 'preview.html');
  fs.copyFileSync(path.join(contract, 'article.md'), path.join(fixtures, 'article.md'));
  for (const [example, filename, exitCode] of [['exported', 'article.md', 0], ['failed', 'missing.md', 1]]) {
    const input = path.join(fixtures, filename);
    const expected = JSON.parse(fs.readFileSync(path.join(contract, example + '.json'), 'utf8'));
    assert.equal(expected.source.path, '/workspace/' + filename);
    expected.source.path = input;
    if (expected.artifact) {
      assert.equal(expected.artifact.path, '/workspace/preview.html');
      expected.artifact.path = preview;
    }
    const run = spawnSync(process.execPath, [cli, 'export', input, '--output', preview, '--json'], { encoding: 'utf8' });
    assert.equal(run.status, exitCode, run.stderr);
    assert.deepEqual(JSON.parse(run.stdout), expected);
  }


  const skillScripts = path.join(packageRoot, 'skills', 'wechat-publish-markdown', 'scripts');
  const skillLauncher = path.join(skillScripts, 'preview-handoff.sh');
  assert.ok(fs.existsSync(skillLauncher), 'Packaged Skill launcher is missing');
  assert.ok(fs.existsSync(path.join(skillScripts, 'preview-handoff.mjs')), 'Packaged Skill verifier is missing');
  if (process.platform !== 'win32') {
    const handoff = path.join(packageRoot, 'docs', 'fixtures', 'handoff-v1');
    const brief = JSON.parse(fs.readFileSync(path.join(handoff, 'standalone-preview.json'), 'utf8'));
    const expected = JSON.parse(fs.readFileSync(path.join(handoff, 'standalone-preview-result.json'), 'utf8'));
    const manuscript = path.join(fixtures, 'article.md');
    const briefFile = path.join(fixtures, 'brief.json');
    brief.manuscript.path = manuscript;
    brief.workspacePath = fixtures;
    fs.writeFileSync(briefFile, JSON.stringify(brief));
    expected.manuscript.path = manuscript;
    expected.receipt.source.path = manuscript;
    expected.receipt.artifact.path = preview;
    const installedBin = path.resolve(packageRoot, '../../.bin');
    const run = spawnSync('/bin/sh', [skillLauncher, briefFile, preview], {
      cwd: fixtures, encoding: 'utf8',
      env: { HOME: fixtures, PATH: [installedBin, path.dirname(process.execPath)].join(path.delimiter) },
    });
    assert.equal(run.status, 0, run.stderr);
    assert.deepEqual(JSON.parse(run.stdout), expected);
    assert.equal(createHash('sha256').update(fs.readFileSync(preview)).digest('hex'), expected.receipt.artifact.sha256);
    console.log('Installed Markdown Skill produced the expected v1 preview result.');
  }

  const clipContract = path.join(packageRoot, 'docs', 'fixtures', 'clipboard-result-v2');
  const clipSource = path.join(fixtures, 'article.md');
  const helperDir = path.join(fixtures, 'isolated-clipboard');
  fs.mkdirSync(helperDir);
  const captured = path.join(helperDir, 'request');
  fs.writeFileSync(path.join(helperDir, 'osascript'), '#!/bin/sh\n/bin/cat > "$CLIP_CAPTURE"\nexit "$CLIP_EXIT"\n', { mode: 0o700 });
  for (const [example, save, fail, exit] of [
    ['copied', false, false, 0], ['failed', false, true, 1], ['partial', true, true, 1],
  ]) {
    // Non-macOS has no supported clipboard backend. Unit tests cover the confirmation contract on every OS.
    if (process.platform !== 'darwin' && !fail) continue;
    const expected = JSON.parse(fs.readFileSync(path.join(clipContract, example + '.json'), 'utf8'));
    expected.source.path = clipSource;
    expected.clipboard.platform = process.platform;
    if (expected.artifact) expected.artifact.path = preview;
    const args = [cli, 'export', clipSource, '--clip', '--json', ...(save ? ['--output', preview] : [])];
    const run = spawnSync(process.execPath, args, { encoding: 'utf8', env: {
      ...process.env, PATH: helperDir, CLIP_CAPTURE: captured, CLIP_EXIT: fail ? '1' : '0',
    } });
    assert.equal(run.status, exit, run.stderr);
    assert.deepEqual(JSON.parse(run.stdout), expected);
    if (fail) {
      assert.match(run.stderr, process.platform === 'darwin' ? /osascript exited with code 1/ : /not yet natively supported/);
    }
    if (process.platform === 'darwin') assert.match(fs.readFileSync(captured, 'utf8'), /^set the clipboard to «data HTML[0-9a-f]+»\n$/);
  }


  const articleBrief = path.join(fixtures, 'public-article-brief.json');
  fs.writeFileSync(articleBrief, JSON.stringify({ schemaVersion: 1, taskId: 'package-task', contentId: 'package-content',
    goal: 'Verify installed association', completion: 'export',
    manuscript: { path: source, sha256: exported.source.sha256 } }));
  const linked = spawnSync(process.execPath, [cli, 'link-article', articleBrief, '--account-id', 'synthetic-account',
    '--article-url', 'https://mp.weixin.qq.com/s?__biz=c3ludGhldGlj&mid=123&idx=2&sn=0123456789abcdef0123456789abcdef',
    '--association-dir', path.join(fixtures, 'article-associations'), '--confirm'], { encoding: 'utf8' });
  assert.equal(linked.status, 0, linked.stderr);
  const articleReceipt = JSON.parse(linked.stdout);
  assert.equal(articleReceipt.status, 'linked');
  assert.equal(articleReceipt.contentId, 'package-content');
  assert.equal(articleReceipt.article.identity.index, 2);
  assert.equal(articleReceipt.article.verification, 'user_confirmed');
  assert.equal(articleReceipt.draft, null);
  assert.deepEqual(articleReceipt.analysis, { destination: null, dataStatus: 'unknown' });
  assert.equal(createHash('sha256').update(fs.readFileSync(source)).digest('hex'), exported.source.sha256);

  function checkFailure(args, code) {
    const processResult = spawnSync(process.execPath, [cli, 'export', source, ...args, '--json'], { encoding: 'utf8' });
    assert.equal(processResult.status, 1, processResult.stderr);
    const result = JSON.parse(processResult.stdout);
    assert.equal(result.schemaVersion, 1);
    assert.equal(result.status, 'failed');
    assert.equal(result.artifact, null);
    assert.equal(result.nextAction, 'correct_input_or_output');
    assert.ok(result.diagnostics.some(issue => issue.code === code && issue.severity === 'error'));
    return result;
  }
  checkFailure(['--output', fixtures], 'OUTPUT_ERROR');
  checkFailure(['--output', source], 'OUTPUT_ERROR');
  const missingOutput = checkFailure([], 'INPUT_ERROR');
  assert.match(missingOutput.diagnostics[0].message, /requires --output/);
  assert.equal(createHash('sha256').update(fs.readFileSync(source)).digest('hex'), exported.source.sha256);
  fs.writeFileSync(source, 'Synthetic [TODO]');
  const failedPreflight = checkFailure(['--output', output, '--strict'], 'PREFLIGHT_FAILED');
  assert.ok(failedPreflight.diagnostics.some(issue => issue.code === 'PREFLIGHT' && issue.line === 1));
  assert.equal(fs.readFileSync(output, 'utf8'), html);
  fs.writeFileSync(source, '![Missing image](local://missing.png)');
  const rejectedOutput = path.join(fixtures, 'rejected.html');
  const rejected = spawnSync(process.execPath, [cli, 'export', source, '--output', rejectedOutput, '--strict'], { encoding: 'utf8' });
  assert.equal(rejected.status, 1, 'Missing media must fail the installed CLI');
  assert.match(rejected.stderr, /not found|ENOENT|missing/i);
  checkFailure(['--output', rejectedOutput], 'MEDIA_ERROR');
  assert.ok(!fs.existsSync(rejectedOutput), 'Rejected export wrote a partial file');
  console.log('Installed functionality passed: SDK rendering/formulas, publisher processing, CLI export, portable media and missing-media rejection.');
})().catch(error => { console.error(error); process.exitCode = 1; });

import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

const repo = path.resolve(__dirname, '..');
const launcher = path.join(repo, 'skills/wechat-publish-markdown/scripts/preview-handoff.sh');
const cli = path.join(repo, 'bin/wechat-pub.ts');
const register = require.resolve('ts-node/register/transpile-only');
const sample = fs.readFileSync(path.join(repo, 'docs/fixtures/export-result-v1/article.md'), 'utf8');
const digest = (bytes: Buffer | string) => createHash('sha256').update(bytes).digest('hex');
const roots: string[] = [];
const cliTestTimeout = 45_000;

afterEach(() => {
  for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true });
});

function workspace(name = 'analysis-preview', markdown = sample) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'wechat handoff ')));
  roots.push(root);
  const bin = path.join(root, 'tools');
  fs.mkdirSync(bin);
  fs.symlinkSync(process.execPath, path.join(bin, 'node'));
  const workingDir = path.join(root, 'article project');
  const source = path.join(workingDir, 'posts', 'article draft.md');
  const output = path.join(root, 'preview file.html');
  const briefPath = path.join(root, 'brief.json');
  const fixturePath = path.join(repo, 'docs/fixtures/handoff-v1', name + '.json');
  const brief = JSON.parse(fs.readFileSync(fixturePath, 'utf8'));
  brief.workspacePath = workingDir;
  if (brief.manuscript) brief.manuscript = { path: source, sha256: digest(markdown) };
  fs.mkdirSync(path.dirname(source), { recursive: true });
  fs.writeFileSync(source, markdown);
  fs.writeFileSync(briefPath, JSON.stringify(brief));
  const calls = path.join(root, 'calls');
  const env: NodeJS.ProcessEnv = { PATH: bin, HOME: root, TS_NODE_PROJECT: path.join(repo, 'tsconfig.json'), CALLS: calls };

  function tool(name: string, script: string) {
    fs.writeFileSync(path.join(bin, name), '#!' + process.execPath + '\n' + script, { mode: 0o755 });
  }
  function attempt(args: string[] = [], pathOverride?: string) {
    return spawnSync('/bin/sh', [launcher, briefPath, output, ...args], {
      cwd: root, env: { ...env, PATH: pathOverride ?? bin }, encoding: 'utf8',
    });
  }
  return { root, workingDir, source, output, briefPath, brief, bin, calls, env, tool, attempt };
}

const realCli = 'const child = require("node:child_process").spawnSync(process.execPath, '
  + JSON.stringify(['-r', register, cli]).slice(0, -1)
  + ', ...args], { stdio: "inherit" }); process.exit(child.status ?? 1);';
const argsAndLog = 'const args = process.argv.slice(2); require("node:fs").appendFileSync(process.env.CALLS, JSON.stringify(args) + "\\n");';

function installStableNpx(state: ReturnType<typeof workspace>) {
  state.tool('npm', 'console.log("11.0.0");');
  state.tool('npx', [
    argsAndLog,
    'if (args[1]?.endsWith("@latest")) { console.log("2.1.1"); process.exit(0); }',
    'if (args[1] !== "@rbbtsn0w/wechat-publisher@2.1.1") process.exit(17);',
    'args.splice(0, 2);',
    realCli,
  ].join('\n'));
}

function blocker(result: ReturnType<ReturnType<typeof workspace>['attempt']>, code: string) {
  expect(result.status).toBe(1);
  expect(result.stdout).toBe('');
  expect(JSON.parse(result.stderr)).toMatchObject({ code, nextAction: expect.any(String) });
}

describe.skipIf(process.platform === 'win32')('Markdown Skill v1 preview handoff', () => {
  it('uses the same task, original source and working directory, and reopens verified HTML', () => {
    const state = workspace('analysis-preview', sample + '\n![Synthetic cover](/assets/cover.png)\n');
    const assets = path.join(state.workingDir, 'assets');
    fs.mkdirSync(assets);
    const cover = path.join(assets, 'cover.png');
    fs.copyFileSync(path.join(repo, 'docs/fixtures/sync-result-v1/cover.png'), cover);
    state.brief.assets = [{ path: cover, role: 'inline' }];
    fs.writeFileSync(state.briefPath, JSON.stringify(state.brief));
    state.tool('wechat-pub', argsAndLog + realCli);

    const run = state.attempt();
    expect(run.status, run.stderr).toBe(0);
    const result = JSON.parse(run.stdout);
    expect(result).toEqual({
      schemaVersion: 1, taskId: state.brief.taskId, contentId: state.brief.contentId,
      completion: 'preview', manuscript: state.brief.manuscript,
      receipt: expect.objectContaining({
        schemaVersion: 1, status: 'exported', source: state.brief.manuscript, nextAction: 'open_preview',
        artifact: { path: state.output, sha256: digest(fs.readFileSync(state.output)) },
      }),
    });
    const expected = result.receipt.artifact;
    const firstOpen = fs.readFileSync(expected.path);
    const html = firstOpen.toString('utf8');
    expect(html).toContain('春日观察');
    expect(html).toContain('The source provides no share count.');
    expect(html).toContain('data:image/png;base64,');
    expect(digest(firstOpen)).toBe(expected.sha256);
    expect(digest(fs.readFileSync(expected.path))).toBe(expected.sha256);
    expect(digest(fs.readFileSync(state.source))).toBe(state.brief.manuscript.sha256);
    expect(JSON.parse(fs.readFileSync(state.calls, 'utf8').trim().split('\n').at(-1)!))
      .toEqual(['export', state.source, '--output', state.output, '--json']);
  }, cliTestTimeout);

  it('keeps the standalone manuscript when CLI is missing or the user declines setup, and resumes through approved npx', () => {
    const state = workspace('standalone-preview');
    state.brief.completion = 'export';
    fs.writeFileSync(state.briefPath, JSON.stringify(state.brief));
    installStableNpx(state);
    blocker(state.attempt(), 'CLI_UNAVAILABLE');
    expect(fs.existsSync(state.calls)).toBe(false);
    expect(fs.existsSync(state.output)).toBe(false);
    const run = state.attempt(['--npx']);
    expect(run.status, run.stderr).toBe(0);
    expect(JSON.parse(run.stdout)).toMatchObject({
      taskId: state.brief.taskId, contentId: state.brief.contentId, completion: 'export', manuscript: state.brief.manuscript,
    });
    expect(fs.readFileSync(state.calls, 'utf8').trim().split('\n').map(line => JSON.parse(line))).toEqual([
      ['--yes', '@rbbtsn0w/wechat-publisher@latest', '--version'],
      ['--yes', '@rbbtsn0w/wechat-publisher@2.1.1', 'export', '--help'],
      ['--yes', '@rbbtsn0w/wechat-publisher@2.1.1', 'export', state.source, '--output', state.output, '--json'],
    ]);
    expect(digest(fs.readFileSync(state.source))).toBe(state.brief.manuscript.sha256);
  }, cliTestTimeout);

  it('retains the brief when Node is missing from the Agent and reuses it after the Agent sees Node', () => {
    const state = workspace();
    const before = fs.readFileSync(state.briefPath);
    const terminal = spawnSync(path.join(state.bin, 'node'), ['--version'], { encoding: 'utf8' });
    expect(terminal.status).toBe(0);
    blocker(state.attempt([], state.root), 'NODE_UNAVAILABLE');
    expect(fs.readFileSync(state.briefPath)).toEqual(before);
    expect(digest(fs.readFileSync(state.source))).toBe(state.brief.manuscript.sha256);
    state.tool('wechat-pub', argsAndLog + realCli);
    expect(state.attempt().status).toBe(0);
  }, cliTestTimeout);

  it('returns a next action without changing the manuscript when npm cannot get the package', () => {
    const state = workspace();
    state.tool('npm', 'console.log("11.0.0");');
    state.tool('npx', 'console.error("fixture registry unavailable"); process.exit(1);');
    blocker(state.attempt(['--npx']), 'PACKAGE_UNAVAILABLE');
    expect(digest(fs.readFileSync(state.source))).toBe(state.brief.manuscript.sha256);
    expect(fs.existsSync(state.output)).toBe(false);
  });


  it('reports a failed start separately from a missing executable', () => {
    const state = workspace();
    state.tool('wechat-pub', 'process.exit(0);');
    fs.chmodSync(path.join(state.bin, 'wechat-pub'), 0o644);
    const start = state.attempt();
    blocker(start, 'TOOL_START_FAILED');
    expect(JSON.parse(start.stderr).nextAction).toContain('EACCES');

    state.tool('npm', 'process.exit(7);');
    blocker(state.attempt(['--npx']), 'NPM_PROBE_FAILED');
  });

  it('reports a timed-out export without returning an earlier artifact', () => {
    const state = workspace();
    state.tool('wechat-pub', argsAndLog + realCli);
    fs.writeFileSync(state.output, 'previous preview');
    const preloader = path.join(state.root, 'timeout-stub.cjs');
    fs.writeFileSync(preloader, [
      'const assert = require("node:assert/strict");',
      'const child = require("node:child_process");',
      'const realSpawn = child.spawnSync;',
      'let probeTimeout;',
      'child.spawnSync = function (command, args, options) {',
      '  if (command !== "wechat-pub") return realSpawn.apply(this, arguments);',
      '  if (args.includes("--help")) {',
      '    probeTimeout = options.timeout;',
      '    return { status: 0, stdout: "Standalone HTML preview --json", stderr: "" };',
      '  }',
      '  if (options.timeout !== undefined) {',
      '    assert.ok(Number.isFinite(probeTimeout) && probeTimeout > 0);',
      '    assert.ok(options.timeout > probeTimeout);',
      '    assert.equal(options.killSignal, "SIGKILL");',
      '  }',
      '  return { status: null, error: { code: "ETIMEDOUT" }, stdout: "", stderr: "" };',
      '};',
      'require("node:module").syncBuiltinESMExports();',
    ].join('\n'));
    state.env.NODE_OPTIONS = '--require=' + JSON.stringify(preloader);
    blocker(state.attempt(), 'TOOL_TIMEOUT');
    expect(fs.readFileSync(state.output, 'utf8')).toBe('previous preview');
    expect(digest(fs.readFileSync(state.source))).toBe(state.brief.manuscript.sha256);
  });

  it('preserves a previous preview but never links it in the failed export receipt', () => {
    const state = workspace('analysis-preview', sample + '\n![missing](/assets/missing.png)\n');
    state.tool('wechat-pub', argsAndLog + realCli);
    fs.writeFileSync(state.output, 'previous preview');
    const run = state.attempt();
    expect(run.status).toBe(1);
    const result = JSON.parse(run.stdout);
    expect(result).toMatchObject({
      taskId: state.brief.taskId, manuscript: state.brief.manuscript,
      receipt: { status: 'failed', artifact: null, nextAction: 'correct_input_or_output',
        diagnostics: expect.arrayContaining([expect.objectContaining({ code: 'MEDIA_ERROR' })]) },
    });
    expect(fs.readFileSync(state.output, 'utf8')).toBe('previous preview');
    expect(digest(fs.readFileSync(state.source))).toBe(state.brief.manuscript.sha256);
  }, cliTestTimeout);

  it('rejects a changed manuscript before probing or running the CLI', () => {
    const state = workspace();
    state.tool('wechat-pub', argsAndLog + realCli);
    fs.appendFileSync(state.source, '\nEdited during setup.\n');
    blocker(state.attempt(), 'MANUSCRIPT_CHANGED');
    expect(fs.existsSync(state.calls)).toBe(false);
  });

  it('refuses to use a receipt from a different source or with the wrong output digest', () => {
    for (const change of ['source', 'artifact']) {
      const state = workspace();
      state.tool('wechat-pub', [
        'const args = process.argv.slice(2);',
        'if (args[1] === "--help") { console.log("--output Standalone HTML preview, --json"); process.exit(0); }',
        'const html = ' + JSON.stringify('<!doctype html><meta charset="utf-8"><p>other</p>') + ';',
        'require("node:fs").writeFileSync(args[3], html);',
        'const amount = ' + JSON.stringify(change) + ';',
        'console.log(JSON.stringify({ schemaVersion: 1, status: "exported", nextAction: "open_preview", diagnostics: [],',
        '  source: { path: amount === "source" ? args[1] + ".other" : args[1], sha256: ' + JSON.stringify(state.brief.manuscript.sha256) + ' },',
        '  artifact: { path: args[3], sha256: amount === "artifact" ? "0".repeat(64) : require("node:crypto").createHash("sha256").update(html).digest("hex") } }));',
      ].join('\n'));
      blocker(state.attempt(), change === 'source' ? 'RECEIPT_MISMATCH' : 'ARTIFACT_UNVERIFIED');
    }
  });


  it('reports when an approved stable package does not support the preview contract', () => {
    const state = workspace('standalone-preview');
    state.tool('npm', 'console.log("11.0.0");');
    state.tool('npx', [
      argsAndLog,
      'if (args[1]?.endsWith("@latest")) { console.log("2.1.0"); process.exit(0); }',
      'if (args[1]?.endsWith("@2.1.0")) { console.log("Old HTML fragment export"); process.exit(0); }',
      'process.exit(17);',
    ].join('\n'));
    blocker(state.attempt(['--npx']), 'CLI_INCOMPATIBLE');
    expect(fs.existsSync(state.output)).toBe(false);
  });

  it('verifies the archive digest before invoking npx and again before export', () => {
    const state = workspace('standalone-preview');
    const archive = path.join(state.root, 'verified package.tgz');
    fs.writeFileSync(archive, 'synthetic archive marker');
    fs.writeFileSync(state.output, 'previous preview');
    state.tool('npm', 'console.log("11.0.0");');
    state.tool('npx', [
      argsAndLog,
      'if (args[5] !== "--help") process.exit(17);',
      'require("node:fs").writeFileSync(' + JSON.stringify(archive) + ', "replaced during setup");',
      'console.log("Standalone HTML preview --json");',
    ].join('\n'));
    blocker(state.attempt(['--archive', archive, '--archive-sha256', '0'.repeat(64)]), 'ARCHIVE_UNVERIFIED');
    expect(fs.existsSync(state.calls)).toBe(false);
    const confirmedDigest = digest(fs.readFileSync(archive));
    blocker(state.attempt(['--archive', archive, '--archive-sha256', confirmedDigest]), 'ARCHIVE_UNVERIFIED');
    expect(fs.readFileSync(state.calls, 'utf8').trim().split('\n')).toHaveLength(1);
    expect(fs.readFileSync(state.output, 'utf8')).toBe('previous preview');
    expect(digest(fs.readFileSync(state.source))).toBe(state.brief.manuscript.sha256);
  });

  it('resumes the same manuscript with the approved archive', () => {
    const state = workspace('standalone-preview');
    const archive = path.join(state.root, 'verified package.tgz');
    fs.writeFileSync(archive, 'synthetic archive marker');
    state.tool('npm', 'console.log("11.0.0");');
    state.tool('npx', [
      argsAndLog,
      'if (args[1] !== ' + JSON.stringify('--package=' + archive) + ') process.exit(17);',
      'args.splice(0, 4);',
      realCli,
    ].join('\n'));
    const run = state.attempt(['--archive', archive, '--archive-sha256', digest(fs.readFileSync(archive))]);
    expect(run.status, run.stderr).toBe(0);
    expect(JSON.parse(run.stdout)).toMatchObject({
      taskId: state.brief.taskId, manuscript: state.brief.manuscript, receipt: { status: 'exported' },
    });
    expect(digest(fs.readFileSync(state.source))).toBe(state.brief.manuscript.sha256);
  }, cliTestTimeout);

  it('keeps a requested draft outside the local preview flow and preserves the existing dry-run target', () => {
    const state = workspace('standalone-draft');
    const config = path.join(state.workingDir, 'wechat.config.yml');
    fs.writeFileSync(config, 'appId: ' + state.brief.target.accountRef + '\nauthor: ' + state.brief.target.author + '\n');
    state.tool('wechat-pub', argsAndLog + realCli);
    blocker(state.attempt(), 'DRAFT_REQUESTED');
    expect(fs.existsSync(state.calls)).toBe(false);
    const sync = (options: string[]) => spawnSync(process.execPath,
      ['-r', register, cli, 'sync', state.source, '--dry-run', ...options],
      { cwd: state.workingDir, env: state.env, encoding: 'utf8' });
    const result = sync(['--json']);
    expect(result.status, result.stderr).toBe(0);
    expect(JSON.parse(result.stdout)).toMatchObject({
      status: 'validated', account: state.brief.target.accountRef, source: state.brief.manuscript, draft: null,
    });
    expect(sync([]).stdout).toContain('Author: ' + state.brief.target.author);
    expect(digest(fs.readFileSync(state.source))).toBe(state.brief.manuscript.sha256);
  }, cliTestTimeout);

  it('protects existing task inputs when a destination aliases one of them', () => {
    const state = workspace();
    fs.linkSync(state.source, state.output);
    state.tool('wechat-pub', argsAndLog + realCli);
    blocker(state.attempt(), 'OUTPUT_UNSAFE');
    expect(fs.existsSync(state.calls)).toBe(false);
    expect(digest(fs.readFileSync(state.source))).toBe(state.brief.manuscript.sha256);
  });

  it('requests a saved version for an analysis brief that has no manuscript, without running a tool', () => {
    const state = workspace('analysis-start');
    state.tool('wechat-pub', argsAndLog + realCli);
    blocker(state.attempt(), 'MANUSCRIPT_REQUIRED');
    expect(fs.existsSync(state.calls)).toBe(false);
  });
});

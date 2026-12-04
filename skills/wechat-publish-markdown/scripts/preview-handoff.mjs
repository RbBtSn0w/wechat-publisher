import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';

const publisher = '@rbbtsn0w/wechat-publisher';
const sha = /^[a-f0-9]{64}$/;
const id = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const diagnosticCodes = new Set(['INPUT_ERROR', 'RENDER_ERROR', 'MEDIA_ERROR', 'PREFLIGHT', 'PREFLIGHT_FAILED', 'OUTPUT_ERROR']);

class Blocked extends Error {
  constructor(code, nextAction) {
    super(nextAction);
    this.code = code;
  }
}

function block(code, nextAction) {
  throw new Blocked(code, nextAction);
}

const matches = (value, pattern) => typeof value === 'string' && pattern.test(value);
const localPath = value => typeof value === 'string' && path.isAbsolute(value) && !/[\0\r\n]/.test(value);
const hash = bytes => createHash('sha256').update(bytes).digest('hex');

function fileBytes(file, code, nextAction) {
  try {
    if (fs.statSync(file).isFile()) return fs.readFileSync(file);
  } catch {
    // All unreadable files use the same recovery action.
  }
  block(code, nextAction);
}

function readJSON(bytes, code, nextAction) {
  try {
    return JSON.parse(bytes.toString('utf8'));
  } catch {
    block(code, nextAction);
  }
}

function assertDestination(output, inputs) {
  const destination = fs.lstatSync(output, { throwIfNoEntry: false });
  // Keep the task inputs safe even when an existing destination is a hard link.
  if (destination && (!destination.isFile() || inputs.some(input => {
    const stat = fs.statSync(input, { throwIfNoEntry: false });
    return stat?.dev === destination.dev && stat?.ino === destination.ino;
  }))) {
    block('OUTPUT_UNSAFE', 'Choose a separate regular preview file outside the task inputs.');
  }
}

function invoke(command, prefix, args, cwd, timeout = 120_000) {
  const result = spawnSync(command, [...prefix, ...args], {
    cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout, killSignal: 'SIGKILL',
  });
  if (result.error) {
    const { code } = result.error;
    if (code === 'ETIMEDOUT') {
      block('TOOL_TIMEOUT', 'Check the tool or npm connection, then retry the same brief.');
    }
    if (code === 'ENOENT') {
      if (command === 'wechat-pub') {
        block('CLI_UNAVAILABLE', 'Use a compatible installed CLI or approve the first-preview npx route.');
      }
      block('NPM_UNAVAILABLE', 'Make npm and npx visible to the Agent shell, then resume the same brief.');
    }
    const errorCode = matches(code, /^E[A-Z0-9_]+$/) ? ' (' + code + ')' : '';
    block('TOOL_START_FAILED', 'Check that ' + command + ' can start in the Agent shell' + errorCode + ', then resume the same brief.');
  }
  return result;
}

function verifyArchive(archive, sha256) {
  const nextAction = 'Get a verified preview archive and check its published SHA-256 before resuming.';
  const bytes = fileBytes(archive, 'ARCHIVE_UNVERIFIED', nextAction);
  if (hash(bytes) !== sha256) block('ARCHIVE_UNVERIFIED', nextAction);
}

function previewCLI(options, cwd) {
  let command = 'wechat-pub';
  let prefix = [];
  if (options.npx || options.archive) {
    const npm = invoke('npm', [], ['--version'], cwd);
    if (npm.status !== 0) block('NPM_PROBE_FAILED', 'Check why npm --version failed in the Agent shell, then resume the same brief.');

    command = 'npx';
    if (options.archive) {
      verifyArchive(options.archive, options['archive-sha256']);
      prefix = ['--yes', '--package=' + options.archive, '--', 'wechat-pub'];
    } else {
      const latest = invoke(command, ['--yes', publisher + '@latest'], ['--version'], cwd);
      const version = latest.stdout?.trim();
      if (latest.status !== 0 || !matches(version, /^\d+\.\d+\.\d+$/)) {
        block('PACKAGE_UNAVAILABLE', 'Restore npm access or use a verified preview archive, then resume the same brief.');
      }
      prefix = ['--yes', publisher + '@' + version];
    }
  }

  const help = invoke(command, prefix, ['export', '--help'], cwd);
  if (help.status !== 0) {
    if (command === 'wechat-pub') {
      block('CLI_PROBE_FAILED', 'Check why wechat-pub export --help failed in the Agent shell, then resume the same brief.');
    }
    block('PACKAGE_UNAVAILABLE', 'Check the npm package retrieval failure or use a verified preview archive, then resume the same brief.');
  }
  if (!/standalone HTML preview/i.test(help.stdout) || !/--json\b/.test(help.stdout)) {
    const nextAction = command === 'wechat-pub'
      ? 'Use a compatible installed CLI or approve the first-preview npx route.'
      : 'Select a verified preview archive that supports standalone HTML and JSON export.';
    block('CLI_INCOMPATIBLE', nextAction);
  }
  return { command, prefix };
}

function validDiagnostic(issue) {
  return issue && diagnosticCodes.has(issue.code) && ['error', 'warning'].includes(issue.severity)
    && typeof issue.message === 'string' && (issue.field === undefined || typeof issue.field === 'string')
    && (issue.line === undefined || (Number.isInteger(issue.line) && issue.line >= 1));
}

function readReceipt(run, source, sha256) {
  const nextAction = 'Keep the manuscript and rerun with a compatible exporter for the active task.';
  const receipt = readJSON(run.stdout ?? '', 'RECEIPT_UNAVAILABLE', nextAction);
  if (receipt?.schemaVersion !== 1 || receipt.source?.path !== source
    || (receipt.source.sha256 !== sha256 && receipt.source.sha256 !== null)
    || !Array.isArray(receipt.diagnostics) || !receipt.diagnostics.every(validDiagnostic)) {
    block('RECEIPT_MISMATCH', nextAction);
  }
  if (run.status === 0 && receipt.status === 'exported'
    && receipt.source.sha256 === sha256 && receipt.nextAction === 'open_preview') return receipt;
  if (run.status === 1 && receipt.status === 'failed' && receipt.artifact === null
    && receipt.diagnostics.length && receipt.nextAction === 'correct_input_or_output') return receipt;
  block('RECEIPT_MISMATCH', nextAction);
}

function verifyArtifact(artifact, output) {
  const nextAction = 'Export again to a writable preview file with a compatible exporter before sharing a link.';
  if (artifact?.path !== output || !matches(artifact.sha256, sha) || !fs.lstatSync(output, { throwIfNoEntry: false })?.isFile()) {
    block('ARTIFACT_UNVERIFIED', nextAction);
  }
  const bytes = fileBytes(output, 'ARTIFACT_UNVERIFIED', nextAction);
  let html;
  try {
    html = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    block('ARTIFACT_UNVERIFIED', nextAction);
  }
  if (hash(bytes) !== artifact.sha256 || !/^\s*<!doctype html>/i.test(html)
    || !/<meta\s+charset=["']?utf-8["']?\s*\/?>/i.test(html)) {
    block('ARTIFACT_UNVERIFIED', nextAction);
  }
}

function main() {
  const usage = 'Pass an absolute brief path and an absolute preview path. Choose either --npx or --archive <file> --archive-sha256 <sha256> after approval.';
  let args;
  try {
    args = parseArgs({
      allowPositionals: true,
      options: { npx: { type: 'boolean' }, archive: { type: 'string' }, 'archive-sha256': { type: 'string' } },
    });
  } catch {
    block('USAGE', usage);
  }
  const { values, positionals } = args;
  if (positionals.length !== 2 || !positionals.every(localPath)
    || (values.npx && values.archive !== undefined)
    || ((values.archive !== undefined || values['archive-sha256'] !== undefined)
      && (!localPath(values.archive) || !matches(values['archive-sha256'], sha)))) {
    block('USAGE', usage);
  }
  const [briefFile, output] = positionals.map(value => path.resolve(value));
  const repairBrief = 'Use the v1 brief for the active task and verify its local paths and fields.';
  const brief = readJSON(fileBytes(briefFile, 'BRIEF_UNREADABLE', repairBrief), 'BRIEF_INVALID', repairBrief);
  if (brief?.schemaVersion !== 1 || !matches(brief.taskId, id) || !matches(brief.contentId, id)
    || !matches(brief.goal, /\S/) || !['preview', 'export', 'draft'].includes(brief.completion)
    || (brief.workspacePath !== undefined && !localPath(brief.workspacePath))) {
    block('BRIEF_INVALID', repairBrief);
  }
  if (brief.completion === 'draft') {
    block('DRAFT_REQUESTED', 'Review the selected target account and use the Skill draft flow with explicit write consent.');
  }
  if (brief.manuscript === undefined) {
    block('MANUSCRIPT_REQUIRED', 'Save or locate the Markdown in this task and record its path and SHA-256 in the brief.');
  }
  if (!localPath(brief.manuscript?.path) || !matches(brief.manuscript.sha256, sha)) block('BRIEF_INVALID', repairBrief);
  const manuscript = { path: brief.manuscript.path, sha256: brief.manuscript.sha256 };
  const assets = brief.assets === undefined ? [] : brief.assets;
  if (!Array.isArray(assets) || assets.some(asset => !localPath(asset?.path))) block('BRIEF_INVALID', repairBrief);
  const source = path.resolve(manuscript.path);
  const protectedPaths = [briefFile, source, ...assets.map(asset => asset.path)];
  if (values.archive) protectedPaths.push(values.archive);
  const cwd = brief.workspacePath === undefined ? path.dirname(source) : path.resolve(brief.workspacePath);
  if (!fs.statSync(cwd, { throwIfNoEntry: false })?.isDirectory()) {
    block('WORKSPACE_UNAVAILABLE', 'Restore the task working directory before retrying the same manuscript.');
  }
  const readSource = () => fileBytes(source, 'MANUSCRIPT_UNAVAILABLE', 'Restore or confirm the saved Markdown path in this task.');
  const verifySource = () => {
    if (hash(readSource()) !== manuscript.sha256) {
      block('MANUSCRIPT_CHANGED', 'Confirm the intended manuscript revision before updating its SHA-256 and resuming.');
    }
  };
  verifySource();
  assertDestination(output, protectedPaths);
  const { command, prefix } = previewCLI(values, cwd);

  // Setup may take time. Check the same task inputs immediately before exporting.
  verifySource();
  assertDestination(output, protectedPaths);
  if (values.archive) verifyArchive(values.archive, values['archive-sha256']);
  const run = invoke(command, prefix, ['export', source, '--output', output, '--json'], cwd, 180_000);
  const receipt = readReceipt(run, source, manuscript.sha256);
  if (receipt.status === 'exported') {
    verifySource();
    verifyArtifact(receipt.artifact, output);
  }
  const { taskId, contentId, completion } = brief;
  const result = { schemaVersion: 1, taskId, contentId, completion, manuscript, receipt };
  process.stdout.write(JSON.stringify(result) + '\n');
  if (receipt.status === 'failed') process.exitCode = 1;
}

try {
  main();
} catch (error) {
  const blocker = error instanceof Blocked
    ? error : new Blocked('LOCAL_FILE_ERROR', 'Check the local brief, working directory and output file, then resume the same task.');
  process.stderr.write(JSON.stringify({ code: blocker.code, nextAction: blocker.message }) + '\n');
  process.exitCode = 1;
}

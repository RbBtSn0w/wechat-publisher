import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

import {
  CARD_MARKER,
  PREVIEW_ASSET_RE,
  PR_PREVIEW_RELEASE_TAG,
  checksumVerifyCommand,
  isPreviewAssetForPr,
  previewAssetName,
  renderArtifactPanel,
  renderDirectPreviewCard,
  renderExpiredPreviewCard,
  renderReleasedPreviewCard,
} from './card.mjs';

export {
  CARD_MARKER,
  PREVIEW_ASSET_RE,
  PR_PREVIEW_RELEASE_TAG,
  checksumVerifyCommand,
  isPreviewAssetForPr,
  previewAssetName,
  renderArtifactPanel,
  renderDirectPreviewCard,
  renderExpiredPreviewCard,
  renderReleasedPreviewCard,
};

export const archive = 'pr-preview.tgz';
export const npmRegistry = 'https://registry.npmjs.org';
export const mirrorRegistry = 'https://npm.pkg.github.com';
const corePattern = '(?:0|[1-9][0-9]*)\\.(?:0|[1-9][0-9]*)\\.(?:0|[1-9][0-9]*)';
const stablePattern = new RegExp('^' + corePattern + '$');
const pkg = '@rbbtsn0w/wechat-publisher';
const publishConfig = { access: 'public', registry: npmRegistry + '/' };

function core(version) {
  assert(typeof version === 'string' && version === version.trim() && stablePattern.test(version), 'Invalid stable npm version');
  return version.split('.').map(BigInt);
}

function compare(left, right) {
  for (const [i, segment] of left.entries()) {
    if (segment !== right[i]) return segment > right[i] ? 1 : -1;
  }
  return 0;
}

function suffix(pr, head) {
  assert(/^[1-9][0-9]*$/.test(pr) && /^[0-9a-f]{40}$/.test(head), 'Invalid PR identity');
  const prefix = head.slice(0, 7);
  return '-dev.pr' + pr + '.' + (/^0[0-9]{6}$/.test(prefix) ? 'g' + prefix : prefix);
}

export function versionFor(manifest, pr, head, latest) {
  let version = core(manifest.split(/[-+]/, 1)[0]);
  if (latest !== null) {
    const minimum = core(latest);
    minimum[2] += 1n;
    if (compare(version, minimum) < 0) version = minimum;
  }
  return version.join('.') + suffix(pr, head);
}

export async function readLatest(request = fetch) {
  const url = npmRegistry + '/' + encodeURIComponent(pkg) + '/latest';
  const response = await request(url, {
    signal: AbortSignal.timeout(10000),
    cache: 'no-store',
    redirect: 'error',
    headers: { 'Cache-Control': 'no-cache' },
  });
  assert(response.ok, 'npm latest lookup failed (' + response.status + ')');
  const { name, version } = await response.json();
  assert.equal(name, pkg, 'npm latest package does not match');
  core(version);
  return version;
}

export function guard(version, baseline, latest) {
  const preview = core(version.split('-', 1)[0]);
  assert(baseline !== null, 'No verified build-time npm latest. Rerun PR CI.');
  assert(compare(preview, core(baseline)) > 0, 'Preview does not exceed its build baseline');
  assert(compare(preview, core(latest)) > 0, 'Stable npm latest caught up. Rerun PR CI.');
}

function digest(bytes, algorithm, encoding) {
  return createHash(algorithm).update(bytes).digest(encoding);
}

export function verify(dir, expected, publication = false) {
  const receipt = JSON.parse(readFileSync(join(dir, 'receipt.json'), 'utf8'));
  for (const key of ['pr', 'head', 'runId', 'attempt']) {
    assert.equal(receipt[key], expected[key], 'Preview ' + key + ' does not match');
  }
  assert.equal(receipt.name, pkg, 'Preview receipt package does not match');
  const versionSuffix = suffix(receipt.pr, receipt.head);
  assert(receipt.version.endsWith(versionSuffix), 'Invalid preview version suffix');
  core(receipt.version.slice(0, -versionSuffix.length));
  const path = join(dir, archive);
  const bytes = readFileSync(path);
  assert.equal(receipt.sha256, digest(bytes, 'sha256', 'hex'), 'Archive SHA-256 does not match');
  assert.equal(readFileSync(join(dir, 'SHA256SUMS'), 'utf8'),
    receipt.sha256 + '  ' + archive + '\n', 'Checksum file does not match');
  const packed = JSON.parse(execFileSync('tar', ['-xOzf', path, 'package/package.json'], {
    encoding: 'utf8', timeout: 10000,
  }));
  assert.equal(packed.name, pkg, 'Packed package name does not match');
  assert.equal(packed.version, receipt.version, 'Packed package version does not match');
  if (publication) assert.deepEqual(packed.publishConfig, publishConfig, 'Unexpected publishConfig');
  return { ...receipt, integrity: 'sha512-' + digest(bytes, 'sha512', 'base64') };
}

export function card(receipt, artifactId, repo, { npm, mirror, direct = false } = {}) {
  assert(/^[1-9][0-9]*$/.test(artifactId) && /^[\w.-]+\/[\w.-]+$/.test(repo));
  const serverUrl = process.env.GITHUB_SERVER_URL || 'https://github.com';
  const root = serverUrl + '/' + repo;
  const artifactUrl = root + '/actions/runs/' + receipt.runId + '/artifacts/' + artifactId;
  const artifactName = 'pr-preview-' + receipt.pr + '-' + receipt.head + '-attempt-' + receipt.attempt;
  if (npm?.available || mirror?.available) {
    return renderReleasedPreviewCard({
      repository: repo,
      version: receipt.version,
      headSha: receipt.head,
      runId: receipt.runId,
      attempt: receipt.attempt,
      artifactId,
      sha256: receipt.sha256,
      npmAvailable: Boolean(npm?.available),
      npmNext: Boolean(npm?.next),
      mirrorAvailable: Boolean(mirror?.available),
      mirrorNext: Boolean(mirror?.next),
      serverUrl,
    });
  }
  const base = {
    repository: repo,
    prNumber: receipt.pr,
    version: receipt.version,
    headSha: receipt.head,
    stableBaseline: receipt.baseline ?? undefined,
    runId: receipt.runId,
    attempt: receipt.attempt,
    artifactId,
    artifactName,
    artifactUrl,
    sha256: receipt.sha256,
    serverUrl,
  };
  if (direct) {
    const assetName = previewAssetName(receipt.pr, receipt.head);
    return renderDirectPreviewCard({
      ...base,
      downloadUrl: root + '/releases/download/' + PR_PREVIEW_RELEASE_TAG + '/' + assetName,
    });
  }
  return renderArtifactPanel(base);
}

function actionIdentity() {
  return {
    pr: process.env.PR_NUMBER, head: process.env.PR_HEAD,
    runId: process.env.SOURCE_RUN_ID || process.env.GITHUB_RUN_ID,
    attempt: process.env.PACKAGING_ATTEMPT || process.env.GITHUB_RUN_ATTEMPT,
  };
}

async function main([command, dir]) {
  if (command === 'prepare') {
    const { pr, head } = actionIdentity();
    let baseline = null;
    try {
      baseline = await readLatest();
    } catch (error) {
      console.warn('::warning::' + error.message + '. Building an artifact-only preview.');
    }
    const manifest = JSON.parse(readFileSync('package.json', 'utf8'));
    writeFileSync(join(dir, 'baseline.json'), JSON.stringify(baseline) + '\n');
    writeFileSync(join(dir, 'version.txt'), versionFor(manifest.version, pr, head, baseline) + '\n');
  } else if (command === 'seal') {
    const sha256 = digest(readFileSync(join(dir, archive)), 'sha256', 'hex');
    const receipt = {
      ...actionIdentity(), name: pkg, sha256,
      version: readFileSync(join(dir, 'version.txt'), 'utf8').trim(),
      baseline: JSON.parse(readFileSync(join(dir, 'baseline.json'), 'utf8')),
    };
    writeFileSync(join(dir, 'SHA256SUMS'), sha256 + '  ' + archive + '\n');
    writeFileSync(join(dir, 'receipt.json'), JSON.stringify(receipt, null, 2) + '\n');
    verify(dir, actionIdentity());
  } else if (command === 'verify') {
    console.log(JSON.stringify(verify(dir, actionIdentity(), process.env.CHECK_PUBLICATION === 'true')));
  } else if (command === 'card') {
    const receipt = verify(dir, actionIdentity());
    console.log(card(receipt, process.env.ARTIFACT_ID, process.env.GITHUB_REPOSITORY));
  } else if (command === 'card-direct') {
    const receipt = verify(dir, actionIdentity());
    console.log(
      card(receipt, process.env.ARTIFACT_ID, process.env.GITHUB_REPOSITORY, { direct: true }),
    );
  } else {
    throw new Error('Expected prepare, seal, verify, card, or card-direct');
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main(process.argv.slice(2));
}

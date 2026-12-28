import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { parse } from 'yaml';
import {
  CARD_MARKER,
  PREVIEW_ASSET_RE,
  PR_PREVIEW_RELEASE_TAG,
  card,
  checksumVerifyCommand,
  guard,
  isPreviewAssetForPr,
  previewAssetName,
  readLatest,
  renderExpiredPreviewCard,
  verify,
  versionFor,
} from '../.github/pr-preview/preview.mjs';
import { observe } from '../.github/pr-preview/publish.mjs';

const { name } = JSON.parse(readFileSync('package.json', 'utf8'));
const workflow = parse(readFileSync('.github/workflows/ci.yml', 'utf8'));
const publication = parse(readFileSync('.github/workflows/pr-preview-publish.yml', 'utf8'));
const cleanup = parse(readFileSync('.github/workflows/pr-preview-cleanup.yml', 'utf8'));
const head = '0123456' + 'a'.repeat(33);
const version = '2.1.5-dev.pr89.g0123456';
const repo = 'RbBtSn0w/' + name.split('/')[1];
const identity = { head, pr: '89', runId: '7', attempt: '1' };

test('version follows package-specific stable latest and normalizes a numeric prefix with leading zero', async () => {
  const latest = await readLatest(async (url, options) => {
    assert.match(url, /^https:\/\/registry\.npmjs\.org\//);
    assert(url.includes(encodeURIComponent(name) + '/latest'));
    assert.equal(options.cache, 'no-store');
    return Response.json({ name, version: '2.1.4' });
  });
  assert.equal(versionFor('1.0.0', '89', head, latest), version);
  assert.equal(versionFor('3.0.0-rc.1', '89', head, latest), '3.0.0-dev.pr89.g0123456');
  assert.equal(versionFor('1.0.0', '89', head, null), '1.0.0-dev.pr89.g0123456');
  for (const body of [{ name }, { name, version: '2.1.4\n' }, { name: 'wrong', version: '2.1.4' }]) {
    await assert.rejects(readLatest(async () => Response.json(body)));
  }
  await assert.rejects(readLatest(async () => new Response('', { status: 503 })));
  assert.throws(() => guard(version, null, latest), /build-time/);
  assert.throws(() => guard(version, latest, '2.1.5'), /caught up/);
  assert.doesNotThrow(() => guard(version, latest, latest));
});

test('previewAssetName, isPreviewAssetForPr, and checksumVerifyCommand enforce strict invariants', () => {
  const asset = previewAssetName(89, head);
  assert.equal(asset, 'wechat-publisher-pr-89-0123456.tgz');
  assert.ok(!asset.includes('+'));
  assert.match(asset, PREVIEW_ASSET_RE);
  assert.throws(() => previewAssetName(0, head), /Invalid PR number/);
  assert.throws(() => previewAssetName('89', 'short'), /40-character/);

  assert.equal(isPreviewAssetForPr('wechat-publisher-pr-89-0123456.tgz', 89), true);
  assert.equal(isPreviewAssetForPr('wechat-publisher-pr-890-0123456.tgz', 89), false);
  assert.equal(isPreviewAssetForPr('wechat-publisher-pr-8-0123456.tgz', 89), false);
  assert.equal(isPreviewAssetForPr('other-release-file.tgz', 89), false);

  const cmd = checksumVerifyCommand();
  assert.equal(
    cmd,
    'if command -v sha256sum >/dev/null 2>&1; then sha256sum -c SHA256SUMS; else shasum -a 256 -c SHA256SUMS; fi',
  );
  assert.doesNotMatch(cmd, /&&.*\|\|/);
});

function archiveFixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'preview-verify-'));
  t.after(() => rmSync(dir, { force: true, recursive: true }));
  mkdirSync(join(dir, 'package'));
  function pack(packed, receiptFields = {}) {
    writeFileSync(join(dir, 'package/package.json'), JSON.stringify(packed));
    execFileSync('tar', ['-czf', 'pr-preview.tgz', 'package/package.json'], { cwd: dir });
    const sha256 = createHash('sha256').update(readFileSync(join(dir, 'pr-preview.tgz'))).digest('hex');
    const receipt = { ...identity, name, version, sha256, baseline: '2.1.4', ...receiptFields };
    writeFileSync(join(dir, 'receipt.json'), JSON.stringify(receipt));
    writeFileSync(join(dir, 'SHA256SUMS'), sha256 + '  pr-preview.tgz\n');
    return receipt;
  }
  return { dir, pack };
}

test('downloaded bytes must match identity, package name, version and checksum', t => {
  const { dir, pack } = archiveFixture(t);
  const publishConfig = JSON.parse(readFileSync('package.json', 'utf8')).publishConfig;
  pack({ name, version, publishConfig });
  assert.equal(verify(dir, identity, true).version, version);
  assert.throws(() => verify(dir, { ...identity, head: 'b'.repeat(40) }), /head/);
  assert.throws(() => verify(dir, { ...identity, attempt: '2' }), /attempt/);
  writeFileSync(join(dir, 'pr-preview.tgz'), 'changed archive');
  assert.throws(() => verify(dir, identity), /SHA-256/);
  pack({ name: 'wrong', version, publishConfig });
  assert.throws(() => verify(dir, identity), /package name/);
  pack({ name, version: '1.0.0', publishConfig });
  assert.throws(() => verify(dir, identity), /package version/);
  pack({ name, version, publishConfig: { directory: 'other' } });
  assert.throws(() => verify(dir, identity, true), /publishConfig/);
});

test('registry read-back avoids re-publishing known or ambiguous versions', async () => {
  const integrity = 'sha512-fixture';
  const calls = [];
  const common = {
    integrity, version,
    write: () => { calls.push('write'); return 1; },
    wait: () => {},
    next: () => version,
  };
  assert.deepEqual(await observe({ ...common, lookup: () => integrity }), { available: true, next: true });
  assert.deepEqual(await observe({
    ...common, lookup: () => integrity, next: () => 'some-other-version',
  }), { available: true, next: false });
  await assert.rejects(observe({ ...common, lookup: () => 'conflict' }), /integrity differs/);
  await assert.rejects(observe({ ...common, lookup: () => { throw new Error('unavailable'); } }), /unavailable/);
  assert.deepEqual(calls, []);
  const retry = Object.assign(new Error('unavailable'), { code: 'E503' });
  let callsToRead = 0;
  const observations = [null, retry, integrity];
  assert.deepEqual(await observe({ ...common, lookup: () => {
    callsToRead += 1;
    const value = observations.shift();
    if (value instanceof Error) throw value;
    return value;
  }, next: () => [version] }), { available: true, next: true });
  assert.equal(callsToRead, 3);
  assert.deepEqual(await observe({ ...common, write: undefined, lookup: () => null }),
    { available: false, next: false });
  assert.deepEqual(await observe({ ...common, lookup: () => integrity, next: () => [version, 'other'] }),
    { available: true, next: false });
  assert.deepEqual(calls, ['write']);
});

function bashBlocks(markdown) {
  return [...markdown.matchAll(/```bash\n([\s\S]*?)\n```/g)].map(match => match[1]);
}

function assertRevertSeparated(markdown, label) {
  for (const block of bashBlocks(markdown)) {
    const installsPreview = /pr-preview|\$preview_file|pr-preview\.tgz|-dev\.pr/.test(block);
    if (installsPreview) {
      assert.doesNotMatch(block, /@latest/, label + ' must keep @latest revert outside preview install block');
    }
  }
  assert.ok(
    bashBlocks(markdown).some(block => block.includes('@latest')),
    label + ' should include a separate revert code block',
  );
}

test('cards present exact commands and per-registry state', t => {
  const { pack } = archiveFixture(t);
  const artifactReceipt = pack({ name, version }, { baseline: null });
  const artifactPanel = card(artifactReceipt, '123', repo);
  assert.match(artifactPanel, /### PR dev preview \(build artifact\)/);
  assert.match(artifactPanel, /\*\*Not published to npm yet\*\*/);
  assert.match(artifactPanel, /could not be verified/);
  assert.match(artifactPanel, /gh run download 7 --repo RbBtSn0w\/wechat-publisher/);
  assert.ok(artifactPanel.includes('(cd "$preview_dir" && ' + checksumVerifyCommand() + ') && \\'));
  assert.ok(artifactPanel.includes('npm exec --yes --ignore-scripts --package="$preview_dir/pr-preview.tgz" -- wechat-pub --version'));
  assert.doesNotMatch(artifactPanel, /\(cd "\$preview_dir" &&[^)]*npm exec/);
  assert.match(artifactPanel, /npm install -g --ignore-scripts @rbbtsn0w\/wechat-publisher@latest/);
  assert.match(artifactPanel, /\/actions\/runs\/7\/artifacts\/123/);
  assert(artifactPanel.includes(artifactReceipt.sha256) && artifactPanel.includes(head));
  assertRevertSeparated(artifactPanel, 'artifact panel');

  const directReceipt = pack({ name, version }, { baseline: '2.1.4' });
  const directCard = card(directReceipt, '123', repo, { direct: true });
  const downloadUrl =
    'https://github.com/' + repo + '/releases/download/' + PR_PREVIEW_RELEASE_TAG + '/wechat-publisher-pr-89-0123456.tgz';
  assert(directCard.startsWith(CARD_MARKER + '\n<!-- direct-preview:' + head + ' -->\n'));
  assert(directCard.includes('npm exec --yes --ignore-scripts --allow-remote=root --package=' + downloadUrl + ' -- wechat-pub --version'));
  assert(directCard.includes('npm install -g --ignore-scripts --allow-remote=root ' + downloadUrl));
  assert(directCard.includes('npm install -g --ignore-scripts @rbbtsn0w/wechat-publisher@latest'));
  assert(directCard.includes('gh workflow run pr-preview-publish.yml --ref main -f source_run_id=7 -f npmjs=true'));
  assert.ok(directCard.includes('(cd "$preview_dir" && ' + checksumVerifyCommand() + ') && \\'));
  assert.ok(directCard.includes('npm exec --yes --ignore-scripts --package="$preview_dir/pr-preview.tgz" -- wechat-pub --version'));
  assert.doesNotMatch(directCard, /\(cd "\$preview_dir" &&[^)]*npm exec/);
  assert(directCard.indexOf('npm exec --yes --ignore-scripts --allow-remote=root --package=') < directCard.indexOf('<details>'));
  assertRevertSeparated(directCard, 'direct card');

  const expiredMerged = renderExpiredPreviewCard({ repository: repo, headSha: head, merged: true });
  assert(expiredMerged.startsWith(CARD_MARKER + '\n<!-- pr-preview-expired -->\n'));
  assert.match(expiredMerged, /This PR was merged/);
  assert(expiredMerged.includes('npm install -g --ignore-scripts @rbbtsn0w/wechat-publisher@latest'));
  const expiredClosed = renderExpiredPreviewCard({ repository: repo, headSha: head, merged: false });
  assert.match(expiredClosed, /This PR was closed/);

  const npm = card(artifactReceipt, '123', repo, { npm: { available: true, next: false } });
  const mirror = card(artifactReceipt, '123', repo, { mirror: { available: true, next: true } });
  const both = card(artifactReceipt, '123', repo, {
    npm: { available: true, next: true }, mirror: { available: true, next: false },
  });
  assert(npm.startsWith(CARD_MARKER + '\n<!-- verified-registry-preview:' + head + ' -->\n'));
  assert.match(npm, /### PR dev preview \(published to npm\)/);
  assert(npm.includes('npm exec --yes --ignore-scripts --package=' + name + '@' + version + ' -- wechat-pub --version'));
  assert(npm.includes('npm install -g --ignore-scripts ' + name + '@' + version));
  assert(npm.indexOf('Quick try') < npm.indexOf('<details>'));
  assert.match(npm, /Unconfirmed/);
  assert.doesNotMatch(npm, /read:packages/);
  assertRevertSeparated(npm, 'npm released card');
  assert.match(mirror, /### PR dev preview \(published to GitHub Packages\)/);
  assert.match(mirror, /npm pack --ignore-scripts --registry=https:\/\/npm\.pkg\.github\.com/);
  assert.match(mirror, /read:packages/);
  assert.match(mirror, /Pointed here/);
  assertRevertSeparated(mirror, 'mirror released card');
  assert.match(both, /\*\*npm\*\*[\s\S]+\*\*GitHub Packages\*\*/);
});

const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;
const commentJob = workflow.jobs['pr-preview-comment'];

function githubScript(step, github, context, core, env) {
  return new AsyncFunction('github', 'context', 'core', 'process', 'require', step.with.script)(
    github, context, core, { env }, mod => {
      if (mod === 'node:fs') return { readFileSync };
      if (mod === 'node:path') return { join };
      if (mod === 'node:crypto') return { createHash };
      throw new Error('Unexpected module: ' + mod);
    },
  );
}

test('resolve the successful packaging attempt on comment reruns and reject unavailable or stale archives', async () => {
  for (const job of [commentJob, publication.jobs.publish]) {
    const source = job.steps.find(step => step.id === 'source');
    const pr = { number: 89, state: 'open', head: { sha: head, repo: { id: 2 } }, base: { ref: 'main', repo: { id: 2 } } };
    const run = {
      path: '.github/workflows/ci.yml@refs/pull/89/merge', id: 7, event: 'pull_request', run_attempt: 2,
      repository: { id: 2 }, head_repository: { id: 2 }, head_sha: head,
      conclusion: 'success', pull_requests: [{ number: 89, head: { sha: head } }],
    };
    const jobs = [{
      run_id: 7, name: 'PR preview package', run_attempt: 1, conclusion: 'success',
      steps: [{ name: 'Upload verified preview', conclusion: 'success' }],
    }];
    // The rerun surfaces a carried-forward packaging record without a matching upload.
    jobs.push({ ...jobs[0], run_attempt: 2 });
    const artifactName = 'pr-preview-89-' + head + '-attempt-1';
    let artifacts = [{ name: artifactName, id: 123, expired: false }];
    const outputs = {};
    const env = { SOURCE_RUN_ID: '7' };
    const exec = () => githubScript(source, {
      rest: {
        actions: {
          getWorkflowRun: async () => ({ data: run }),
          listJobsForWorkflowRun: async () => jobs,
          listWorkflowRunArtifacts: async () => artifacts,
        },
        pulls: { get: async () => ({ data: pr }) },
      },
      paginate: (fn, args) => fn(args),
    }, { repo: { owner: 'RbBtSn0w', repo }, payload: { pull_request: { number: 89, head: { sha: head } } } }, {
      notice() {}, setOutput: (key, value) => { outputs[key] = value; },
    }, env);
    if (job === commentJob) {
      const recordedJobs = jobs.splice(0);
      jobs.push({ ...recordedJobs[0], steps: [] });
      env.PREVIEW_ARTIFACT_ID = '123';
      env.PREVIEW_ATTEMPT = '1';
      await exec();
      assert.deepEqual(outputs, { pr: 89, head, attempt: 1, artifact: 123 });
      env.PREVIEW_ATTEMPT = '2';
      await assert.rejects(exec(), /preview archive/);
      env.PREVIEW_ATTEMPT = '1';
      env.PREVIEW_ARTIFACT_ID = '124';
      await assert.rejects(exec(), /preview archive/);
      delete env.PREVIEW_ARTIFACT_ID;
      delete env.PREVIEW_ATTEMPT;
      jobs.splice(0, jobs.length, ...recordedJobs);
    }
    await exec();
    assert.deepEqual(outputs, { pr: 89, head, attempt: 1, artifact: 123 });
    artifacts.push({ name: artifactName.replace(/1$/, '2'), id: 124, expired: false });
    await exec();
    assert.deepEqual(outputs, { pr: 89, head, attempt: 2, artifact: 124 });
    for (const value of [[], [{ name: artifactName, id: 123, expired: true }]]) {
      artifacts = value;
      await assert.rejects(exec(), /unexpired/);
    }
    for (const key of Object.keys(outputs)) delete outputs[key];
    pr.head = { ...pr.head, sha: 'b'.repeat(40) };
    await exec();
    assert.deepEqual(outputs, {});
    assert.equal(job.steps.find(step => step.with?.['artifact-ids']).with['merge-multiple'], true);
  }
  assert.match(commentJob.if, /head\.repo\.full_name == github\.repository/);
  assert.equal(commentJob.permissions.contents, 'write');
  assert.equal(commentJob.permissions['pull-requests'], 'write');
  assert.match(workflow.jobs['pr-preview'].if, /pull_request/);
  assert.equal(workflow.jobs['pr-preview'].outputs['artifact-id'], '${{ steps.upload.outputs.artifact-id }}');
  assert.equal(commentJob.steps[0].env.PREVIEW_ARTIFACT_ID, '${{ needs.pr-preview.outputs.artifact-id }}');
  assert.equal(commentJob.steps[0].env.PREVIEW_ATTEMPT, '${{ needs.pr-preview.outputs.attempt }}');
  assert.equal(workflow.jobs['pr-preview'].permissions.contents, 'read');
  const [source, tooling] = workflow.jobs['pr-preview'].steps;
  assert.equal(source.with.ref, '${{ github.event.pull_request.head.sha }}');
  assert.equal(tooling.with.ref, '${{ github.workflow_sha }}');
  assert.equal(source.with['persist-credentials'], false);
  assert.equal(tooling.with['persist-credentials'], false);
});

test('comment writer publishes rolling release asset, prunes stale assets, preserves published cards and rereads head', async t => {
  const { dir, pack } = archiveFixture(t);
  const receipt = pack({ name, version });
  mkdirSync(join(dir, 'comment-preview'));
  for (const file of ['receipt.json', 'pr-preview.tgz']) {
    writeFileSync(join(dir, 'comment-preview', file), readFileSync(join(dir, file)));
  }
  writeFileSync(
    join(dir, 'comment-preview/card-direct.md'),
    card(receipt, '99999999999999', repo, { direct: true }),
  );
  writeFileSync(
    join(dir, 'comment-preview/card-artifact.md'),
    card(receipt, '99999999999999', repo),
  );
  const archiveBytes = readFileSync(join(dir, 'comment-preview/pr-preview.tgz'));
  const step = commentJob.steps.at(-1);
  let existing = null;
  let selectedArtifact = '123';
  let currentHead = head;
  let releaseExists = false;
  let simulateCreateRace = false;
  let failUpload = false;
  let failUpdateComment = false;
  let storedAssetBytes = Buffer.from('stale-bytes');
  let assets = [
    { id: 1, name: 'wechat-publisher-pr-89-0123456.tgz', state: 'uploaded', size: archiveBytes.length },
    { id: 2, name: 'wechat-publisher-pr-89-deadbee.tgz', state: 'uploaded', size: 12 },
    { id: 3, name: 'wechat-publisher-pr-890-abcdef1.tgz', state: 'uploaded', size: 12 },
    { id: 4, name: 'unrelated-asset.tgz', state: 'uploaded', size: 12 },
  ];
  const ops = [];
  const exec = () => githubScript(step, {
    rest: {
      pulls: { get: async () => ({
        data: { state: 'open', head: { sha: currentHead, repo: { id: 2 } }, base: { ref: 'main', repo: { id: 2 } } },
      }) },
      repos: {
        getReleaseByTag: async () => {
          if (!releaseExists) {
            const err = new Error('Not found');
            err.status = 404;
            throw err;
          }
          return { data: { id: 99 } };
        },
        createRelease: async () => {
          ops.push('createRelease');
          releaseExists = true;
          if (simulateCreateRace) {
            simulateCreateRace = false;
            const err = new Error('Already exists');
            err.status = 422;
            throw err;
          }
          return { data: { id: 99 } };
        },
        listReleaseAssets: async () => assets,
        getReleaseAsset: async () => {
          ops.push('getReleaseAsset');
          return { data: storedAssetBytes };
        },
        deleteReleaseAsset: async ({ asset_id }) => {
          ops.push('delete:' + asset_id);
          assets = assets.filter(a => a.id !== asset_id);
        },
        uploadReleaseAsset: async ({ name: assetName, data }) => {
          if (failUpload) {
            ops.push('uploadFailed:' + assetName);
            throw new Error('simulated upload failure');
          }
          ops.push('upload:' + assetName);
          storedAssetBytes = Buffer.from(data);
          assets.push({ id: 100 + ops.length, name: assetName, state: 'uploaded', size: data.length });
        },
      },
      issues: {
        listComments: async () => existing ? [existing] : [],
        createComment: async ({ body }) => {
          existing = { id: 42, user: { login: 'github-actions[bot]' }, body };
          ops.push('createComment');
        },
        updateComment: async ({ body }) => {
          if (failUpdateComment) {
            ops.push('updateCommentFailed');
            throw new Error('simulated comment update failure');
          }
          existing.body = body;
          ops.push('updateComment');
        },
      },
    },
    paginate: (fn, args) => fn(args),
  }, { repo: { owner: 'RbBtSn0w', repo } }, { notice() {} }, {
    RUNNER_TEMP: dir, PR_NUMBER: '89', PR_HEAD: head, ARTIFACT_ID: selectedArtifact,
    PACKAGING_ATTEMPT: '1', SOURCE_RUN_ID: '7',
  });

  // Stale PR head does nothing.
  currentHead = 'c'.repeat(40);
  await exec();
  assert.deepEqual(ops, []);

  // Missing release triggers createRelease (with 422 race recovery), verifies mismatched asset,
  // deletes same-name before upload, updates comment BEFORE deleting stale asset.
  currentHead = head;
  simulateCreateRace = true;
  await exec();
  assert.deepEqual(ops, [
    'createRelease',
    'getReleaseAsset',
    'delete:1',
    'upload:wechat-publisher-pr-89-0123456.tgz',
    'createComment',
    'delete:2',
  ]);
  assert(assets.some(a => a.id === 3));
  assert(assets.some(a => a.id === 4));
  assert(assets.some(a => a.name === 'wechat-publisher-pr-89-0123456.tgz'));
  assert(!assets.some(a => a.id === 2));
  assert.match(existing.body, /artifacts\/123/);

  // Same-head rerun with verified matching bytes reuses the asset with zero delete/upload calls.
  ops.length = 0;
  await exec();
  assert.deepEqual(ops, ['getReleaseAsset']);

  // Stale assets are preserved if updating the sticky comment fails.
  ops.length = 0;
  assets.push({ id: 22, name: 'wechat-publisher-pr-89-deadbee.tgz', state: 'uploaded', size: 12 });
  existing.body = CARD_MARKER + '\nolder body';
  failUpdateComment = true;
  await assert.rejects(exec(), /simulated comment update failure/);
  assert.deepEqual(ops, ['getReleaseAsset', 'updateCommentFailed']);
  assert(assets.some(a => a.id === 22));
  failUpdateComment = false;

  // Older sticky comment is updated in place and stale asset is deleted after update succeeds.
  ops.length = 0;
  await exec();
  assert.deepEqual(ops, ['getReleaseAsset', 'updateComment', 'delete:22']);

  // Failed replacement upload after deleting same-name asset switches sticky comment to artifact fallback.
  ops.length = 0;
  storedAssetBytes = Buffer.from('corrupt-bytes');
  failUpload = true;
  await assert.rejects(exec(), /simulated upload failure/);
  assert.match(existing.body, /### PR dev preview \(build artifact\)/);
  assert(ops.includes('updateComment'));
  failUpload = false;

  // Already-published registry card for the same head is preserved without overwriting or re-uploading.
  ops.length = 0;
  const publishedBody = CARD_MARKER + '\n<!-- verified-registry-preview:' + head + ' -->\nregistry evidence';
  existing.body = publishedBody;
  await exec();
  assert.deepEqual(ops, []);
  assert.equal(existing.body, publishedBody);
});

test('cleanup workflow skips reopened PRs, removes only closed PR assets, and expires sticky comment', async () => {
  const step = cleanup.jobs.cleanup.steps[0];
  let prState = 'open';
  let merged = false;
  let releaseExists = true;
  let assets = [
    { id: 10, name: 'wechat-publisher-pr-89-0123456.tgz' },
    { id: 11, name: 'wechat-publisher-pr-890-abcdef1.tgz' },
    { id: 12, name: 'unrelated.tgz' },
  ];
  let existing = { id: 50, user: { login: 'github-actions[bot]' }, body: CARD_MARKER + '\nactive preview' };
  const ops = [];
  const exec = () => githubScript(step, {
    rest: {
      pulls: { get: async () => ({ data: { state: prState, merged, head: { sha: head } } }) },
      repos: {
        getReleaseByTag: async () => {
          if (!releaseExists) {
            const err = new Error('Not found');
            err.status = 404;
            throw err;
          }
          return { data: { id: 99 } };
        },
        listReleaseAssets: async () => assets,
        deleteReleaseAsset: async ({ asset_id }) => {
          ops.push('delete:' + asset_id);
          assets = assets.filter(a => a.id !== asset_id);
        },
      },
      issues: {
        listComments: async () => existing ? [existing] : [],
        updateComment: async ({ body }) => {
          existing.body = body;
          ops.push('updateComment');
        },
      },
    },
    paginate: (fn, args) => fn(args),
  }, {
    repo: { owner: 'RbBtSn0w', repo },
    payload: { pull_request: { number: 89, merged, head: { sha: head } } },
  }, { notice() {} }, {});

  // Reopened PR skips cleanup.
  await exec();
  assert.deepEqual(ops, []);

  // Merged PR deletes only its own asset and expires sticky comment.
  prState = 'closed';
  merged = true;
  await exec();
  assert.deepEqual(ops, ['delete:10', 'updateComment']);
  assert.deepEqual(assets.map(a => a.id), [11, 12]);
  assert(existing.body.startsWith(CARD_MARKER + '\n<!-- pr-preview-expired -->\n'));
  assert.match(existing.body, /This PR was merged/);
  assert(existing.body.includes('npm install -g --ignore-scripts @rbbtsn0w/wechat-publisher@latest'));

  // Missing release and missing comment exit cleanly.
  ops.length = 0;
  releaseExists = false;
  existing = null;
  await exec();
  assert.deepEqual(ops, []);
});

test('publish announce job updates sticky comment with released card', async t => {
  const { pack } = archiveFixture(t);
  const receipt = pack({ name, version });
  const panel = card(receipt, '123', repo, { npm: { available: true, next: true } });
  const step = publication.jobs.announce.steps[0];
  let existing = { id: 42, user: { login: 'github-actions[bot]' }, body: CARD_MARKER + '\nold direct card' };
  const ops = [];
  await githubScript(step, {
    rest: {
      pulls: { get: async () => ({
        data: { state: 'open', head: { sha: head, repo: { id: 2 } }, base: { ref: 'main', repo: { id: 2 } } },
      }) },
      issues: {
        listComments: async () => [existing],
        createComment: async () => { ops.push('create'); },
        updateComment: async ({ body }) => { existing.body = body; ops.push('update'); },
      },
    },
    paginate: (fn, args) => fn(args),
  }, { repo: { owner: 'RbBtSn0w', repo } }, { notice() {} }, {
    PR_NUMBER: '89', PR_HEAD: head, PANEL: panel,
  });
  assert.deepEqual(ops, ['update']);
  assert.equal(existing.body, panel);
});

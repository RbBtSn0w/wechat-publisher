import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

export const CARD_MARKER = '<!-- pr-installable-preview -->';
export const PR_PREVIEW_RELEASE_TAG = 'pr-preview';
export const PREVIEW_ASSET_RE = /^wechat-publisher-pr-([1-9]\d*)-([a-f0-9]{7})\.tgz$/;

const PACKAGE_NAME = '@rbbtsn0w/wechat-publisher';
const CLI_BIN = 'wechat-pub';
const ARCHIVE_FILE = 'pr-preview.tgz';
const PR_NUMBER_RE = /^[1-9]\d*$/;
const FULL_SHA_RE = /^[a-f0-9]{40}$/;
const SHA256_RE = /^[a-f0-9]{64}$/;
const REPO_RE = /^[\w.-]+\/[\w.-]+$/;

/**
 * Returns the deterministic GitHub Release asset name for a PR head commit.
 * Uses only lowercase alphanumeric, `-`, and `.` (never `+`, which GitHub
 * Releases rewrites in asset URLs).
 */
export function previewAssetName(prNumber, headSha) {
  const pr = String(prNumber);
  if (!PR_NUMBER_RE.test(pr)) {
    throw new Error(`Invalid PR number: ${prNumber}`);
  }
  if (typeof headSha !== 'string' || !FULL_SHA_RE.test(headSha)) {
    throw new Error('Expected a 40-character lowercase hex commit SHA');
  }
  return `wechat-publisher-pr-${pr}-${headSha.slice(0, 7)}.tgz`;
}

/**
 * Matches only rolling preview tarballs belonging to the exact PR number,
 * protecting other PRs' preview assets and any unrelated release files.
 */
export function isPreviewAssetForPr(assetName, prNumber) {
  if (typeof assetName !== 'string') return false;
  const match = PREVIEW_ASSET_RE.exec(assetName);
  return match !== null && match[1] === String(prNumber);
}

/**
 * Cross-platform SHA-256 verification snippet using explicit `if/else` so a
 * real checksum mismatch from `sha256sum` never falls through into `shasum`.
 */
export function checksumVerifyCommand(checksumFile = 'SHA256SUMS') {
  return `if command -v sha256sum >/dev/null 2>&1; then sha256sum -c ${checksumFile}; else shasum -a 256 -c ${checksumFile}; fi`;
}

function stableRevertBlock(stableBaseline) {
  const label = stableBaseline ? `stable (${stableBaseline})` : 'latest stable';
  return [
    `Switch back to ${label} anytime:`,
    '',
    '```bash',
    `npm install -g --ignore-scripts ${PACKAGE_NAME}@latest`,
    '```',
  ];
}

function commitLink(repository, headSha, serverUrl = 'https://github.com') {
  const shortSha = headSha.slice(0, 7);
  return `[\`${shortSha}\`](${serverUrl}/${repository}/commit/${headSha})`;
}

function validateBaseInput({ repository, prNumber, headSha, artifactId, sha256 }, requireSha256) {
  if (!REPO_RE.test(String(repository))) {
    throw new Error(`Invalid repository: ${repository}`);
  }
  if (!PR_NUMBER_RE.test(String(prNumber))) {
    throw new Error(`Invalid PR number: ${prNumber}`);
  }
  if (typeof headSha !== 'string' || !FULL_SHA_RE.test(headSha)) {
    throw new Error('Expected a 40-character lowercase hex commit SHA');
  }
  if (!PR_NUMBER_RE.test(String(artifactId))) {
    throw new Error(`Invalid artifact ID: ${artifactId}`);
  }
  if (requireSha256) {
    if (typeof sha256 !== 'string' || !SHA256_RE.test(sha256)) {
      throw new Error('Invalid SHA-256 digest');
    }
  } else if (sha256 && !SHA256_RE.test(sha256)) {
    throw new Error('Invalid SHA-256 digest');
  }
}

function appendMaintainerSection(lines, { stableBaseline, runId, attempt, artifactId, headSha, sha256 }) {
  lines.push('<details>', '<summary>Maintainers &amp; build metadata</summary>', '');
  if (stableBaseline) {
    lines.push(
      'Publish this verified build to npm `next`:',
      '',
      '```bash',
      `gh workflow run pr-preview-publish.yml --ref main -f source_run_id=${runId} -f npmjs=true`,
      '```',
      '',
      `- npm \`latest\` at build time: \`${stableBaseline}\``,
    );
  } else {
    lines.push(
      '- Artifact only: npm `latest` could not be verified at build time. Rerun PR CI before publishing to npm.',
    );
  }
  lines.push(
    `- Commit: \`${headSha}\``,
    `- Run \`${runId}\` · packaging attempt \`${attempt}\` · artifact \`${artifactId}\``,
    `- SHA-256: \`${sha256}\``,
    '',
    '</details>',
  );
}

/**
 * Renders the artifact-only preview panel (used in GitHub Actions Step Summary
 * and as the safe fallback for fork PRs without release-upload permissions).
 */
export function renderArtifactPanel(input) {
  const {
    repository,
    prNumber,
    version,
    headSha,
    stableBaseline,
    runId,
    attempt,
    artifactId,
    artifactName,
    artifactUrl,
    sha256,
    serverUrl = 'https://github.com',
  } = input;

  validateBaseInput(input, false);

  const verifyCmd = checksumVerifyCommand();
  const lines = [
    '### PR dev preview (build artifact)',
    '',
    `**Not published to npm yet** — test \`${version}\` (commit ${commitLink(repository, headSha, serverUrl)}) locally from the verified CI archive (available for 14 days).`,
    '',
    '#### Quickest way to try (GitHub CLI)',
    '',
    '```bash',
    'preview_dir="$(mktemp -d)" && \\',
    `gh run download ${runId} --repo ${repository} --name ${artifactName} --dir "$preview_dir" && \\`,
    `(cd "$preview_dir" && ${verifyCmd}) && \\`,
    `npm exec --yes --ignore-scripts --package="$preview_dir/${ARCHIVE_FILE}" -- ${CLI_BIN} --version`,
    '```',
    '',
    `Replace \`--version\` with any \`${CLI_BIN}\` arguments you want to test.`,
    '',
    '<details>',
    '<summary>Install globally, download ZIP manually, or revert to stable</summary>',
    '',
    `- **Manual ZIP:** [Download the preview ZIP](${artifactUrl}) (available for 14 days), extract it, and run \`${verifyCmd}\` inside the extracted folder.`,
    '- **Install globally from extracted folder:**',
    '',
    '```bash',
    `npm install -g --ignore-scripts ./${ARCHIVE_FILE}`,
    `${CLI_BIN} --version`,
    '```',
    '',
    ...stableRevertBlock(stableBaseline),
    '',
    '</details>',
    '',
  ];

  appendMaintainerSection(lines, {
    stableBaseline,
    runId,
    attempt,
    artifactId,
    headSha,
    sha256,
  });

  return lines.join('\n');
}

/**
 * Renders the primary PR comment card backed by a direct, unauthenticated
 * HTTPS tarball URL on the rolling `pr-preview` pre-release.
 */
export function renderDirectPreviewCard(input) {
  const {
    repository,
    version,
    headSha,
    stableBaseline,
    runId,
    attempt,
    artifactId,
    artifactName,
    artifactUrl,
    sha256,
    downloadUrl,
    serverUrl = 'https://github.com',
  } = input;

  validateBaseInput(input, true);

  const verifyCmd = checksumVerifyCommand();
  const lines = [
    CARD_MARKER,
    `<!-- direct-preview:${headSha} -->`,
    '### PR dev preview',
    '',
    `Ready to test \`${version}\` (commit ${commitLink(repository, headSha, serverUrl)}) — direct tarball, no npm login or ZIP extraction needed.`,
    '',
    '#### Quick try (zero install)',
    '',
    '```bash',
    `npm exec --yes --ignore-scripts --allow-remote=root --package=${downloadUrl} -- ${CLI_BIN} --version`,
    '```',
    '',
    `Replace \`--version\` with any \`${CLI_BIN}\` arguments you want to test.`,
    '',
    '#### Install globally (and revert when done)',
    '',
    '```bash',
    `npm install -g --ignore-scripts --allow-remote=root ${downloadUrl}`,
    '```',
    '',
    ...stableRevertBlock(stableBaseline),
    '',
    '<details>',
    '<summary>Verify SHA-256 before running · Offline ZIP &amp; GitHub CLI fallback</summary>',
    '',
    'Download from GitHub Actions and verify `SHA256SUMS` before executing:',
    '',
    '```bash',
    'preview_dir="$(mktemp -d)" && \\',
    `gh run download ${runId} --repo ${repository} --name ${artifactName} --dir "$preview_dir" && \\`,
    `(cd "$preview_dir" && ${verifyCmd}) && \\`,
    `npm exec --yes --ignore-scripts --package="$preview_dir/${ARCHIVE_FILE}" -- ${CLI_BIN} --version`,
    '```',
    '',
    `Or [download the preview ZIP](${artifactUrl}) manually (available for 14 days).`,
    '',
    '</details>',
    '',
  ];

  appendMaintainerSection(lines, {
    stableBaseline,
    runId,
    attempt,
    artifactId,
    headSha,
    sha256,
  });

  return lines.join('\n');
}

/**
 * Renders the expired sticky comment state after a PR is closed or merged.
 */
export function renderExpiredPreviewCard(input) {
  const { repository, headSha, merged = false, serverUrl = 'https://github.com' } = input;

  const stateText = merged ? 'merged' : 'closed';
  const commitPart =
    headSha && FULL_SHA_RE.test(headSha)
      ? ` (last head commit ${commitLink(repository, headSha, serverUrl)})`
      : '';

  return [
    CARD_MARKER,
    '<!-- pr-preview-expired -->',
    '### PR dev preview (expired)',
    '',
    `This PR was ${stateText}${commitPart} and its rolling preview tarball has been removed.`,
    '',
    'To switch back to the latest stable release:',
    '',
    '```bash',
    `npm install -g --ignore-scripts ${PACKAGE_NAME}@latest`,
    '```',
  ].join('\n');
}

/**
 * Renders the registry-published preview card used by `pr-preview-publish.yml`.
 */
export function renderReleasedPreviewCard(input) {
  const {
    repository,
    version,
    headSha,
    runId,
    attempt,
    artifactId,
    sha256,
    npmAvailable,
    npmNext,
    mirrorAvailable,
    mirrorNext,
    serverUrl = 'https://github.com',
  } = input;

  if (!REPO_RE.test(String(repository))) {
    throw new Error(`Invalid repository: ${repository}`);
  }
  if (typeof headSha !== 'string' || !FULL_SHA_RE.test(headSha)) {
    throw new Error('Expected a 40-character lowercase hex commit SHA');
  }
  if (!PR_NUMBER_RE.test(String(artifactId))) {
    throw new Error(`Invalid artifact ID: ${artifactId}`);
  }
  if (typeof sha256 !== 'string' || !SHA256_RE.test(sha256)) {
    throw new Error('Invalid SHA-256 digest');
  }

  const rows = [];
  const spec = `${PACKAGE_NAME}@${version}`;
  if (npmAvailable) {
    rows.push(`| **npm** | \`${spec}\` | ${npmNext ? 'Pointed here' : 'Unconfirmed'} |`);
  }
  if (mirrorAvailable) {
    rows.push(
      `| **GitHub Packages** | \`${spec}\` | ${mirrorNext ? 'Pointed here' : 'Unconfirmed'} |`,
    );
  }
  if (rows.length === 0) return '';

  const root = `${serverUrl}/${repository}`;
  const artifactUrl = `${root}/actions/runs/${runId}/artifacts/${artifactId}`;
  const heading = npmAvailable
    ? '### PR dev preview (published to npm)'
    : '### PR dev preview (published to GitHub Packages)';
  const verifyCmd = checksumVerifyCommand();

  const lines = [
    CARD_MARKER,
    `<!-- verified-registry-preview:${headSha} -->`,
    heading,
    '',
    `Version \`${version}\` is live for commit ${commitLink(repository, headSha, serverUrl)}.`,
    '',
    '#### Quick try (zero install)',
    '',
  ];

  if (npmAvailable) {
    lines.push(
      '```bash',
      `npm exec --yes --ignore-scripts --package=${spec} -- ${CLI_BIN} --version`,
      '```',
      '',
      '#### Install globally (and revert when done)',
      '',
      '```bash',
      `npm install -g --ignore-scripts ${spec}`,
      '```',
      '',
      ...stableRevertBlock(undefined),
      '',
    );
  } else {
    lines.push(
      'Set `GH_PACKAGES_TOKEN` with `read:packages` to fetch the exact package from GitHub Packages.',
      'The temporary config applies to the fetch only. Dependencies install from npmjs.',
      '',
      '```bash',
      'preview_dir="$(mktemp -d)" &&',
      'preview_config="$(mktemp)" &&',
      "printf '%s\\n' '//npm.pkg.github.com/:_authToken=${GH_PACKAGES_TOKEN}' > \"$preview_config\" &&",
      `preview_file="$(npm pack --ignore-scripts --registry=https://npm.pkg.github.com --pack-destination="$preview_dir" --userconfig="$preview_config" ${spec})" &&`,
      'rm -f "$preview_config" &&',
      `npm exec --yes --ignore-scripts --package="$preview_dir/$preview_file" -- ${CLI_BIN} --version`,
      '```',
      '',
      '#### Install globally (and revert when done)',
      '',
      '```bash',
      'npm install -g --ignore-scripts "$preview_dir/$preview_file"',
      '```',
      '',
      ...stableRevertBlock(undefined),
      '',
    );
  }

  lines.push(
    '<details>',
    '<summary>Registry status, `next` channel, and build archive checksum</summary>',
    '',
    `\`${CLI_BIN} update --dev\` follows the shared \`next\` tag on your configured registry. A preview published from any PR can move that tag.`,
    '',
    '| Registry | Package / Version | `next` at read-back |',
    '| --- | --- | --- |',
    ...rows,
    '',
    `- PR head commit: [\`${headSha}\`](${root}/commit/${headSha})`,
    `- [Download the verified build archive](${artifactUrl}) (available for 14 days), extract it, and run \`${verifyCmd}\` inside the extracted folder.`,
    `- Run \`${runId}\` · packaging attempt \`${attempt}\` · artifact \`${artifactId}\``,
    `- SHA-256: \`${sha256}\``,
    '',
    '</details>',
  );

  return lines.join('\n');
}

function runCli() {
  const [mode, inputPath] = process.argv.slice(2);
  const raw = inputPath ? readFileSync(inputPath, 'utf8') : readFileSync(0, 'utf8');
  const data = JSON.parse(raw);
  switch (mode) {
    case 'artifact':
      return renderArtifactPanel(data);
    case 'direct':
      return renderDirectPreviewCard(data);
    case 'expired':
      return renderExpiredPreviewCard(data);
    case 'released':
      return renderReleasedPreviewCard(data);
    default:
      throw new Error(`Unknown card render mode: ${mode ?? '(none)'}`);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.stdout.write(`${runCli()}\n`);
}

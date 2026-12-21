#!/usr/bin/env node

import fs from 'fs';
import path from 'path';
import { Command } from 'commander';
import { deliverReceipt } from '../src/lib/draft-receipt';
import { syncCommand, syncResult } from '../src/commands/sync';
import { usesBinding } from '../src/lib/sync-bound-draft';
import { listCommand } from '../src/commands/list';
import { initCommand } from '../src/commands/init';
import { latestCommand } from '../src/commands/latest';
import { publishDirCommand } from '../src/commands/publish-dir';
import { exportCommand, exportResult } from '../src/commands/export';
import { updateCommand } from '../src/commands/update';
import { linkArticleCommand } from '../src/commands/link-article';
import { doctorCommand } from '../src/commands/doctor';
import { formatErrorWithHints } from '../src/lib/error-hints';

async function runCommand(action: () => Promise<void>): Promise<void> {
  try {
    await action();
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : String(error);
    console.error(formatErrorWithHints(message));
    process.exitCode = 1;
  }
}

// Helper to get version from package.json regardless of whether we are running from /bin or /dist/bin
const getVersion = () => {
  const pkgPaths = [
    path.join(__dirname, '../package.json'),    // Running from /bin (ts-node)
    path.join(__dirname, '../../package.json'), // Running from /dist/bin (compiled)
  ];
  for (const p of pkgPaths) {
    if (fs.existsSync(p)) {
      return JSON.parse(fs.readFileSync(p, 'utf8')).version;
    }
  }
  return 'unknown';
};

const program = new Command();

program
  .name('wechat-pub')
  .description('A CLI tool to sync Markdown blog posts to WeChat Official Account Draft Box')
  .version(getVersion(), '-v, --version', 'output the version number')
  .option('-V', 'output the version number')
  .on('option:V', () => {
    console.log(getVersion());
    process.exit(0);
  })
  .addHelpText('after', `
Example Usage:
  $ wechat-pub init
  $ wechat-pub init --draft newspic --output ./wechat-drafts/my-gallery
  $ wechat-pub sync _posts/2024-03-06-hello.md
  $ wechat-pub latest 5 --force
  $ wechat-pub list 10
  $ wechat-pub export _posts/2024-03-06-hello.md --clip
  $ wechat-pub publish-dir ./wechat-drafts/my-draft
  $ wechat-pub doctor
  $ wechat-pub update
  $ wechat-pub update --beta
  $ wechat-pub update --dev
  `);

program
  .command('init')
  .description('Initialize project configuration or a news/newspic draft directory')
  .option('--draft <type>', 'Create a draft template of type news or newspic')
  .option('-o, --output <dir>', 'Output directory for the draft template')
  .option('--title <title>', 'Draft title')
  .option('--author <author>', 'Draft author')
  .option('--content <content>', 'Draft HTML or image-post caption')
  .option('--digest <digest>', 'Optional news summary')
  .option('--cover <file>', 'News cover image relative to the output directory')
  .option('--images <files...>', 'Newspic image files relative to the output directory, in order')
  .option('--open-comment', 'Enable comments')
  .option('--fans-only-comment', 'Allow comments from fans only')
  .option('-f, --force', 'Overwrite an existing draft.json')
  .option('-c, --config <path>', 'Configuration used to resolve the default author', 'wechat.config.yml')
  .action(async options => {
    try {
      await initCommand({
        ...options,
        needOpenComment: options.openComment,
        onlyFansCanComment: options.fansOnlyComment,
      });
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : String(error);
      console.error(`\n❌ Error: ${message}`);
      process.exitCode = 1;
    }
  });

program
  .command('latest [count]')
  .description('Sync the latest N posts sorted by filename date')
  .option('-f, --force', 'Force sync and overwrite if duplicate exists')
  .option('-d, --dry-run', 'Perform all local steps but don\'t call WeChat API')
  .option('-c, --config <path>', 'Path to a custom configuration file', 'wechat.config.yml')
  .action(async (count, options) => {
    await runCommand(() => latestCommand(count, options));
  });

program
  .command('sync <post-path>')
  .description('Sync a specific Markdown post to WeChat draft box')
  .option('-f, --force', 'Force sync and overwrite if duplicate exists')
  .option('-d, --dry-run', 'Perform all local steps but don\'t call WeChat API')
  .option('-c, --config <path>', 'Path to a custom configuration file', 'wechat.config.yml')
  .option('--content-id <id>', 'Use a stable draft identity (implies --json)')
  .option('--binding-dir <path>', 'Use this directory for draft bindings')
  .option('--create-draft', 'Create a draft for a previously unbound content ID')
  .option('--bind-draft <media-id>', 'Adopt an explicitly selected draft without a remote write')
  .option('--draft-index <index>', 'Zero-based index of the article to adopt')
  .option('--expected-revision <revision>', 'Require this revision before writing or replacing a binding')
  .option('--reconcile', 'Verify a recorded draft result with read-only WeChat requests')
  .option('--preview-output <path>', 'Save a versioned local HTML preview with --dry-run')
  .option('--json', 'Return a versioned draft receipt on stdout')
  .option('--receipt <path>', 'Also save the JSON receipt to a new file (implies --json)')
  .action(async (postPath, options) => {
    if (options.json || options.receipt || usesBinding(options)) {
      const receipt = await syncResult(postPath, options);
      const delivered = await deliverReceipt(receipt, options.receipt);
      if (!delivered || receipt.diagnostics.some(issue => issue.severity === 'error')) process.exitCode = 1;
      return;
    }
    await runCommand(() => syncCommand(postPath, options));
  });

program
  .command('list [count]')
  .description('List recent drafts from WeChat Official Account')
  .option('-c, --config <path>', 'Path to a custom configuration file', 'wechat.config.yml')
  .action(async (count, options) => {
    await runCommand(() => listCommand(count, options));
  });

program
  .command('export <target>')
  .description('Export Markdown or draft directory to inlined WeChat HTML or copy directly to clipboard')
  .option('-c, --clip', 'Copy rich-text HTML into system clipboard (macOS)')
  .option('-o, --output <path>', 'Output file path for the standalone HTML preview')
  .option('--theme <theme>', 'Rendering theme', 'wechat-publisher-legacy')
  .option('--strict', 'Fail export if any preflight warnings or errors occur')
  .option('--no-footnotes', 'Do not append references section at the end of the post')
  .option('--json', 'Write a JSON result for a single Markdown file exported with --output or --clip')
  .action(async (target, options) => {
    if (options.json) {
      const result = await exportResult(target, options);
      process.stdout.write(JSON.stringify(result) + '\n');
      if (result.status === 'failed' || result.status === 'partial') process.exitCode = 1;
      return;
    }
    await runCommand(() => exportCommand(target, options));
  });

program
  .command('publish-dir <dir>')
  .description('Publish a draft payload directory (one JSON + local images) to WeChat draft box')
  .option('-a, --all', 'Publish all draft subdirectories found under the directory')
  .option('-d, --dry-run', 'Resolve placeholders and validate only; do not call WeChat API')
  .option('--strict', 'Enforce strict preflight checks (including 2.35:1 cover aspect ratio)')
  .option('-c, --config <path>', 'Path to a custom configuration file', 'wechat.config.yml')
  .option('--json', 'Return one versioned receipt with ordered directory outcomes')
  .option('--receipt <path>', 'Also save the JSON receipt to a new file (implies --json)')
  .option('--checkpoint <dir>', 'Persist batch progress outside the draft input directory')
  .option('--resume', 'Continue the original batch checkpoint without replaying confirmed writes')
  .option('--reconcile-item <dir>', 'Verify one uncertain item relative to the original batch directory')
  .option('--media-id <id>', 'Exact draft media ID for read-only batch reconciliation')
  .action(async (dir, options) => {
    await runCommand(() => publishDirCommand(dir, options));
  });

program
  .command('link-article <brief-path>')
  .description('Record an explicitly verified public article for a known content task (local only)')
  .option('--account-id <id>', 'Public AppID of the publishing account')
  .option('--article-url <url>', 'Full public WeChat article URL with __biz, mid, idx and sn')
  .option('--confirm', 'Confirm you checked the live article, account and manuscript version')
  .option('--draft-receipt <path>', 'Confirmed stable draft binding receipt for the same source version')
  .option('--association-dir <path>', 'Persistent directory for article associations')
  .option('--expected-revision <revision>', 'Current association revision required for a correction')
  .option('--analysis-destination <url>', 'Optional HTTPS destination to continue analysis')
  .action(async (briefPath, options) => {
    await linkArticleCommand(briefPath, options);
  });

program
  .command('doctor')
  .description('Diagnose environment, credentials, cache directories, and network connectivity')
  .option('-c, --config <path>', 'Path to a custom configuration file', 'wechat.config.yml')
  .option('--json', 'Output machine-readable JSON diagnostics')
  .option('--offline', 'Skip network probes (egress IP, WeChat API, Kroki)')
  .option('--check-token', 'Request a live /cgi-bin/token to verify credentials (invalidates previously issued tokens for the same AppID)')
  .action(async options => {
    await runCommand(() => doctorCommand(options));
  });

program
  .command('update')
  .description('Upgrade wechat-pub CLI to latest, beta, or development version')
  .option('-b, --beta', 'Install the latest beta release')
  .option('--dev', 'Install the latest development release')
  .option('-t, --tag <tag>', 'Install a specific dist-tag or version')
  .option('-d, --dry-run', 'Print the installation command without executing it')
  .action(async options => {
    await runCommand(() => updateCommand(options, getVersion()));
  });

program.parse(process.argv);

import fs from 'fs';
import path from 'path';
import { createHash } from 'node:crypto';
import { loadConfig, requireCredentials } from '../lib/config';
import { WeChatAPIClient } from '../lib/api-client';
import { Uploader } from '../lib/uploader';
import { cacheScope, ResourceCache } from '../lib/cache';
import { TEMP_PATHS } from '../lib/constants';
import {
  DirectorySource, directoryPreflightDiagnostics, discoverDraftDirectories, parseDraftPayload, parseLocalPlaceholder,
  readDraftSource, resolveDraftPayloadMedia, resolveLocalFile,
} from '../lib/directory-draft';
import { confirmedDraft, deliverReceipt, draftFailure, DraftOutcome, validatedDraft } from '../lib/draft-receipt';
import { directoryReceipt, DirectoryItem, DirectoryRun, pendingDirectory, receiptOutsideDraftInputs } from '../lib/directory-receipt';
import { formatErrorWithHints } from '../lib/error-hints';
import { runPreflightCheck } from '../lib/preflight';
import { ArticleValidationError } from '../lib/article-validator';
import { AppConfig } from '../types';

interface PublishDirOptions { all?: boolean; dryRun?: boolean; config?: string; strict?: boolean; json?: boolean; receipt?: string }

export async function publishDirCommand(directory: string, options: PublishDirOptions) {
  if (options.json || options.receipt) {
    const controller = new AbortController();
    const stop = () => controller.abort();
    process.on('SIGINT', stop);
    process.on('SIGTERM', stop);
    try {
      const receipt = await publishDirResult(directory, options, controller.signal);
      const delivered = await deliverReceipt(receipt, options.receipt,
        destination => receiptOutsideDraftInputs(destination, directory, Boolean(options.all)));
      if (!delivered || !['completed', 'validated'].includes(receipt.status)) process.exitCode = 1;
    } finally {
      process.off('SIGINT', stop);
      process.off('SIGTERM', stop);
    }
    return;
  }
  try { await runDirectories(directory, options); }
  catch (err: unknown) {
    console.error(formatErrorWithHints(err instanceof Error ? err.message : 'Unknown failure'));
    process.exit(1);
  }
}

async function publishDirResult(directory: string, options: PublishDirOptions, signal?: AbortSignal) {
  const run: DirectoryRun = { items: [], account: null, diagnostics: [], stage: 'preflight' };
  try { await runDirectories(directory, options, run, signal); }
  catch (error) {
    if (signal?.aborted && error === signal.reason) {
      run.diagnostics.push({ severity: 'error', code: 'BATCH_INTERRUPTED',
        message: 'Inspect the recorded outcomes before continuing with any remaining drafts.' });
      if (run.current && run.stage === 'assets') {
        run.current.stage = 'assets';
        run.current.nextAction = 'inspect_assets';
      }
    } else {
      const failure = draftFailure(run.stage, error);
      if (error instanceof ArticleValidationError) {
        for (const { severity, code, message, line } of error.diagnostics) {
          failure.diagnostics.push({ severity, code, message, line });
        }
      }
      if (run.current) recordOutcome(run.current, failure);
      else run.diagnostics.push(...failure.diagnostics);
    }
  }
  return directoryReceipt(run, Boolean(options.dryRun));
}

function recordOutcome(item: DirectoryItem, outcome: DraftOutcome) {
  const diagnostics = [...item.diagnostics, ...outcome.diagnostics];
  Object.assign(item, outcome, { diagnostics });
}

function snapshot(directory: string, item?: DirectoryItem): { source?: DirectorySource; error?: unknown } {
  try {
    const source = readDraftSource(directory);
    if (item) {
      item.source.path = source.path;
      item.source.sha256 = createHash('sha256').update(source.bytes).digest('hex');
    }
    return { source };
  } catch (error) { return { error }; }
}

async function prepareDirectory(directory: string, source: DirectorySource, cache: ResourceCache,
  config: AppConfig, strict: boolean, item?: DirectoryItem, signal?: AbortSignal) {
  const rawPayload = parseDraftPayload(source);
  const resources = new Map<string, string>();
  const canonicalDir = fs.realpathSync(directory);
  let preflightComplete = false;
  const observeResource = (file: string, sha256: string) => {
    const relative = path.relative(canonicalDir, file);
    if ((resources.has(relative) || preflightComplete) && resources.get(relative) !== sha256) {
      throw new Error('Referenced media changed after preflight.');
    }
    resources.set(relative, sha256);
  };
  const mediaOptions = { directory, cache, limits: config.limits, observeResource, signal };
  const preview = await resolveDraftPayloadMedia(rawPayload, { ...mediaOptions, dryRun: true });
  for (const [i, article] of preview.payload.articles.entries()) {
    const thumb = rawPayload.articles[i].thumb_media_id;
    const coverPath = strict && typeof thumb === 'string' && parseLocalPlaceholder(thumb)
      ? resolveLocalFile(directory, thumb) : undefined;
    const preflight = await runPreflightCheck({
      content: typeof article.content === 'string' ? article.content : '', coverPath, strict,
    });
    if (preflight.issues.length && !item) {
      console.log('\n--- Preflight Check: ' + path.basename(directory) + ' ---');
      for (const issue of preflight.issues) console.log((issue.severity === 'error' ? '❌ [ERROR] ' : '⚠️  [WARN] ') + issue.message);
    }
    const findings = directoryPreflightDiagnostics(preflight.issues, i);
    if (!preflight.passed) throw new ArticleValidationError(findings,
      'Draft [' + path.basename(directory) + '] failed preflight checks. Aborting upload.');
    if (item) item.diagnostics.push(...findings);
  }
  preflightComplete = true;
  if (item) item.source.resources = Array.from(resources, ([path, sha256]) => ({ path, sha256 }));
  return { directory, rawPayload, preview, mediaOptions, item };
}

async function runDirectories(directory: string, options: PublishDirOptions, run?: DirectoryRun, signal?: AbortSignal) {
  const root = path.resolve(directory);
  if (!fs.existsSync(root) || !fs.statSync(root).isDirectory()) throw new Error('Directory not found: ' + root);
  const dirs = options.all ? discoverDraftDirectories(root) : [root];
  if (!dirs.length) throw new Error('No valid draft directories found under ' + root + '.');
  const log = run ? undefined : console.log;
  const inputs = dirs.map(dir => {
    const item = run ? pendingDirectory(dir) : undefined;
    if (item) run?.items.push(item);
    return { dir, item, ...snapshot(dir, item) };
  });
  const config = loadConfig(options.config, { requireCredentials: !options.dryRun && !run });
  if (run) {
    run.account = config.appId || null;
    for (const item of run.items) item.account = run.account;
    if (!options.dryRun) requireCredentials(config);
  }
  const cache = new ResourceCache(options.dryRun ? undefined : { scope: cacheScope(config) });
  const prepared = [];
  for (const { dir, source, error, item } of inputs) {
    if (run) run.current = item;
    signal?.throwIfAborted();
    if (!source) throw error;
    if (dirs.length > 1) log?.('\nProcessing draft directory: ' + path.basename(dir));
    prepared.push(await prepareDirectory(dir, source, cache, config, Boolean(options.strict), item, signal));
  }

  // Every selected payload must pass before constructing a client or starting an upload.
  let writeStage: 'assets' | 'draft' = 'assets';
  const beforeWrite = () => {
    signal?.throwIfAborted();
    if (run) run.stage = writeStage;
  };
  const client = options.dryRun ? undefined : new WeChatAPIClient(config, beforeWrite);
  const uploader = client ? new Uploader(client) : undefined;
  for (const { directory, rawPayload, preview, mediaOptions, item } of prepared) {
    if (run) { run.current = item; run.stage = 'preflight'; }
    signal?.throwIfAborted();
    const dirName = path.basename(directory);
    if (!client) {
      const debugFile = path.join(TEMP_PATHS.debug, 'wechat-publish-dir-dryrun-' + dirName + '-' + Date.now() + '.json');
      fs.writeFileSync(debugFile, JSON.stringify(preview.payload, null, 2), 'utf8');
      log?.('--- Dry Run ---');
      log?.('Directory: ' + directory);
      log?.('Articles: ' + preview.payload.articles.length);
      log?.('Resolved placeholders: ' + preview.stats.placeholderCount);
      log?.('Resolved payload saved to: ' + debugFile);
      if (item) recordOutcome(item, validatedDraft());
    } else {
      writeStage = 'assets';
      if (run) run.stage = 'assets';
      const { payload } = await resolveDraftPayloadMedia(rawPayload, { ...mediaOptions, dryRun: false, uploader });
      signal?.throwIfAborted();
      writeStage = 'draft';
      if (run) run.stage = 'lookup';
      log?.('Uploading resolved payload with ' + payload.articles.length + ' article(s) to WeChat Draft Box...');
      const mediaId = await client.addDraft(payload.articles);
      if (item) recordOutcome(item, confirmedDraft(mediaId));
      log?.('\n✅ Success! Draft [' + dirName + '] created with Media ID: ' + mediaId);
    }
  }
  if (dirs.length > 1) log?.('\n🎉 Batch completed: ' + dirs.length + ' / ' + dirs.length + ' drafts processed successfully.');
}

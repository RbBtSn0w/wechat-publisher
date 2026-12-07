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
import { confirmedDraft, deliverReceipt, draftFailure, draftOutcome, DraftOutcome, validatedDraft } from '../lib/draft-receipt';
import { directoryReceipt, DirectoryItem, DirectoryRun, pendingDirectory, receiptOutsideDraftInputs } from '../lib/directory-receipt';
import { formatErrorWithHints } from '../lib/error-hints';
import { runPreflightCheck } from '../lib/preflight';
import { ArticleValidationError } from '../lib/article-validator';
import { AppConfig } from '../types';
import { BatchCheckpoint, BatchCheckpointError } from '../lib/batch-checkpoint';
import { WeChatHttpRejectedError, WeChatRejectedError } from '../lib/write-outcome';

interface PublishDirOptions {
  all?: boolean; dryRun?: boolean; config?: string; strict?: boolean; json?: boolean; receipt?: string;
  checkpoint?: string; resume?: boolean;
  reconcileItem?: string; mediaId?: string;
}
type PersistBatch = ReturnType<BatchCheckpoint['prepare']>['persist'];

export async function publishDirCommand(directory: string, options: PublishDirOptions) {
  if (options.json || options.receipt || options.checkpoint !== undefined || options.resume
    || options.reconcileItem !== undefined || options.mediaId !== undefined) {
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
  const checkpoint = options.checkpoint?.trim() ? new BatchCheckpoint(options.checkpoint) : undefined;
  const reconciling = options.reconcileItem !== undefined || options.mediaId !== undefined;
  let persist: PersistBatch | undefined;
  const recordFailure = (error: unknown) => {
    if (error instanceof BatchCheckpointError) {
      run.diagnostics.push({ severity: 'error', code: error.code, message: error.message });
      return;
    }
    if (signal?.aborted && error === signal.reason) {
      run.diagnostics.push({ severity: 'error', code: 'BATCH_INTERRUPTED',
        message: 'Inspect the recorded outcomes before continuing with any remaining drafts.' });
      if (run.current && run.stage === 'assets') {
        run.current.stage = 'assets';
        run.current.nextAction = 'inspect_assets';
      }
    } else {
      const assetValidationFailed = run.stage === 'assets' && error instanceof ArticleValidationError;
      const failure = assetValidationFailed
        ? draftOutcome('failed', 'assets', 'correct_input', 'PREPARATION_FAILED', 'Correct the article before continuing.')
        : draftFailure(run.stage, error);
      if (error instanceof ArticleValidationError) {
        for (const { severity, code, message, line } of error.diagnostics) {
          failure.diagnostics.push({ severity, code, message, line });
        }
      }
      if (run.current && run.items.includes(run.current)) {
        recordOutcome(run.current, failure);
        // Local validation runs between acknowledged uploads, before any draft write.
        if (assetValidationFailed || error instanceof WeChatRejectedError || error instanceof WeChatHttpRejectedError) persist?.();
      } else run.diagnostics.push(...failure.diagnostics);
    }
  };
  const perform = async () => {
    try { await runDirectories(directory, options, run, signal, checkpoint, value => { persist = value; }); }
    catch (error) { recordFailure(error); }
  };
  try {
    if ((options.checkpoint !== undefined && !checkpoint) || ((options.resume || reconciling) && !checkpoint)
      || (options.dryRun && checkpoint) || (reconciling && (!options.reconcileItem?.trim() || !options.mediaId?.trim()))
      || (options.resume && reconciling)) {
      throw new BatchCheckpointError('BATCH_CHECKPOINT_OPTIONS', 'Supply the original checkpoint for resume or read-only reconciliation. Reconciliation requires an item directory and media ID.');
    }
    if (checkpoint) await checkpoint.exclusive(directory, perform);
    else await perform();
  } catch (error) {
    // Checkpoint access errors occur outside the active client.
    run.diagnostics.push({
      severity: 'error', code: error instanceof BatchCheckpointError ? error.code : 'BATCH_CHECKPOINT_FAILED',
      message: error instanceof BatchCheckpointError ? error.message : 'Verify the checkpoint directory and retain its recorded progress.',
    });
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

async function runDirectories(directory: string, options: PublishDirOptions, run?: DirectoryRun, signal?: AbortSignal,
  checkpoint?: BatchCheckpoint, registerPersist?: (persist: PersistBatch) => void) {
  const root = path.resolve(directory);
  if (!fs.existsSync(root) || !fs.statSync(root).isDirectory()) throw new Error('Directory not found: ' + root);
  const dirs = options.all ? discoverDraftDirectories(root) : [root];
  if (!dirs.length) throw new Error('No valid draft directories found under ' + root + '.');
  checkpoint?.assertOutsideInputs(dirs);
  const log = run ? undefined : console.log;
  const continuing = Boolean(options.resume || options.reconcileItem !== undefined);
  const items: DirectoryItem[] = [];
  const inputs = dirs.map(dir => {
    const item = run ? pendingDirectory(dir) : undefined;
    if (item) items.push(item);
    return { dir, item, ...snapshot(dir, item) };
  });
  // A continuation can only report item outcomes once its original checkpoint has been verified.
  if (run && !continuing) run.items = items;
  const config = loadConfig(options.config, { requireCredentials: !options.dryRun && !run });
  if (run) {
    run.account = config.appId || null;
    for (const item of items) item.account = run.account;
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
  const state = checkpoint?.prepare(config, Boolean(options.all), Boolean(options.strict), continuing, items);
  const persist = state?.persist;
  if (persist && run) {
    run.items = items;
    registerPersist?.(persist);
    run.current = undefined;
    run.stage = 'lookup';
    if (options.reconcileItem && options.mediaId && state) {
      const selected = path.resolve(root, options.reconcileItem);
      const item = run.items.find(candidate => candidate.directory === selected);
      if (item?.status !== 'uncertain' || item.stage !== 'draft'
        || run.items.some(other => other.draft?.mediaId === options.mediaId)) {
        throw new BatchCheckpointError('BATCH_RECOVERY_SLOT_INVALID', 'Select one uncertain draft item and a media ID that is not already recorded.');
      }
      const candidates = (await new WeChatAPIClient(config).getAllDrafts()).filter(draft => draft?.media_id === options.mediaId);
      if (candidates.length !== 1 || !state.matchesSubmission(item, candidates[0]?.content?.news_item)) {
        throw new BatchCheckpointError('BATCH_RECOVERY_UNVERIFIED', 'The selected draft did not match the recorded submission. Keep the item pending.');
      }
      item.diagnostics = item.diagnostics.filter(issue => issue.code !== 'WRITE_RESULT_UNKNOWN');
      recordOutcome(item, confirmedDraft(options.mediaId));
      persist();
      if (run.items.some(other => other.status === 'unattempted')) {
        run.diagnostics.push({ severity: 'info', code: 'BATCH_REMAINING', message: 'The selected draft was verified. Resume to handle the remaining items.' });
      }
      return;
    }
    if (run.items.some(item => item.status === 'uncertain' || (item.status === 'failed' && item.nextAction !== 'correct_input'))) {
      throw new BatchCheckpointError('BATCH_WRITE_PENDING', 'Inspect the recorded batch before resuming. Unknown draft or media writes will not be replayed.');
    }
    if (run.items.some(item => item.status === 'failed')) {
      throw new BatchCheckpointError('BATCH_INPUT_CORRECTION_REQUIRED', 'Correct the affected input and start a new batch with only drafts that were not created.');
    }
  }

  // Every selected payload must pass before constructing a client or starting an upload.
  let writeStage: 'assets' | 'draft' = 'assets';
  let submittedArticles: Record<string, unknown>[] | undefined;
  const beforeWrite = () => {
    signal?.throwIfAborted();
    if (run) {
      run.stage = writeStage;
      if (run.current && persist) persist({ item: run.current,
        outcome: draftOutcome('uncertain', writeStage, writeStage === 'assets' ? 'inspect_assets' : 'inspect_remote_draft',
          'WRITE_RESULT_UNKNOWN', 'Verify this dispatched write before attempting another.'),
        articles: writeStage === 'draft' ? submittedArticles : undefined });
    }
  };
  const client = options.dryRun ? undefined : new WeChatAPIClient(config, beforeWrite);
  const uploader = client ? new Uploader(client) : undefined;
  for (const { directory, rawPayload, preview, mediaOptions, item } of prepared) {
    if (persist && item?.status === 'created') continue;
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
      persist?.();
      signal?.throwIfAborted();
      writeStage = 'draft';
      if (run) run.stage = 'lookup';
      submittedArticles = payload.articles;
      log?.('Uploading resolved payload with ' + payload.articles.length + ' article(s) to WeChat Draft Box...');
      const mediaId = await client.addDraft(payload.articles);
      if (item) recordOutcome(item, confirmedDraft(mediaId));
      persist?.();
      log?.('\n✅ Success! Draft [' + dirName + '] created with Media ID: ' + mediaId);
    }
  }
  if (dirs.length > 1) log?.('\n🎉 Batch completed: ' + dirs.length + ' / ' + dirs.length + ' drafts processed successfully.');
}

import { loadConfig, requireCredentials } from '../lib/config';
import { preparePostWithReport, executePreparedPost } from '../lib/processor';
import { WeChatAPIClient } from '../lib/api-client';
import { Uploader } from '../lib/uploader';
import { TEMP_PATHS } from '../lib/constants';
import path from 'path';
import fs from 'fs';
import readline from 'readline';
import { createHash } from 'node:crypto';
import { confirmedDraft, draftFailure, draftOutcome, DraftSource, DraftStage, ReceiptDiagnostic, validatedDraft } from '../lib/draft-receipt';
import { DraftBindingError } from '../lib/draft-binding-store';
import { DraftBindingOptions, DraftBindingReceipt, syncBoundDraft, usesBinding } from '../lib/sync-bound-draft';
import { ArticleValidationError } from '../lib/article-validator';

interface SyncOptions extends DraftBindingOptions { config?: string }

function promptUser(query: string, output: NodeJS.WritableStream): Promise<boolean> {
  const rl = readline.createInterface({ input: process.stdin, output });
  return new Promise(resolve => {
    rl.once('close', () => resolve(false));
    rl.question(query, answer => { resolve(/^(y|yes)$/i.test(answer.trim())); rl.close(); });
  });
}

export async function syncCommand(postPath: string, options: SyncOptions) {
  if (usesBinding(options)) throw new Error('Use the structured sync result for draft binding.');
  await runSync(postPath, options);
}

interface SyncReport {
  account: string | null;
  source: DraftSource;
  stage: DraftStage;
  warnings: ReceiptDiagnostic[];
  binding?: DraftBindingReceipt;
}

export async function syncResult(postPath: string, options: SyncOptions) {
  const report: SyncReport = { account: null, source: { path: path.resolve(postPath), sha256: null }, stage: 'preflight', warnings: [] };
  let outcome;
  try { outcome = await runSync(postPath, options, report); }
  catch (error) {
    if (error instanceof DraftBindingError) {
      outcome = draftOutcome(report.stage === 'preflight' ? 'preflight_failed' : 'failed', report.stage, error.nextAction, error.code, error.message);
    } else if (error instanceof ArticleValidationError && report.binding && report.stage === 'assets') {
      outcome = draftOutcome('failed', 'assets', 'correct_input', 'ARTICLE_VALIDATION_FAILED', 'Correct the final article before retrying.');
      outcome.diagnostics.push(...error.diagnostics.map(({ severity, code, message }) => ({ severity, code, message })));
    } else {
      outcome = draftFailure(report.stage, error);
    }
  }
  return {
    schemaVersion: 1, account: report.account, source: report.source, ...outcome,
    ...(report.binding && { binding: report.binding }),
    diagnostics: [...report.warnings, ...outcome.diagnostics],
  };
}

async function runSync(postPath: string, options: SyncOptions, report?: SyncReport) {
  const dryRun = Boolean(options.dryRun);
  const log = report ? undefined : console.log;
  const config = loadConfig(options.config, { requireCredentials: !dryRun && !report });
  const fullPath = path.resolve(process.cwd(), postPath);
  if (report) report.account = config.appId || null;
  if (!fs.existsSync(fullPath)) throw new Error(`File not found: ${fullPath}`);
  log?.(`Processing post: ${fullPath}`);
  const sourceBytes = report ? fs.readFileSync(fullPath) : undefined;
  if (sourceBytes && report) report.source.sha256 = createHash('sha256').update(sourceBytes).digest('hex');
  if (!dryRun && report) requireCredentials(config);
  const prepared = await preparePostWithReport(fullPath, config, {}, !dryRun, sourceBytes);
  for (const diagnostic of prepared.result.diagnostics) {
    if (report) {
      report.warnings.push({ severity: 'warning', code: diagnostic.code, message: 'Review the source diagnostic' + (diagnostic.line ? ' at line ' + diagnostic.line : '') + '.' });
    } else console.warn(`⚠️ ${diagnostic.message}${diagnostic.resource ? ` [${diagnostic.resource}]` : ''}`);
  }
  if (report && usesBinding(options)) {
    return syncBoundDraft(options, prepared, report.source.sha256!,
      stage => { report.stage = stage; }, binding => { report.binding = binding; },
      message => promptUser(message, process.stderr));
  }
  if (dryRun) {
    const { post, diagnostics, stats } = prepared.result;
    log?.('--- Dry Run ---');
    log?.(`Title: ${post.title}`);
    log?.(`Author: ${post.author}`);
    log?.(`Digest: ${post.digest}`);
    log?.(`Diagnostics: ${diagnostics.length}; degraded Mermaid: ${stats.degradedMermaid}`);
    const safeTitle = post.title.replace(/[^\w\s\u4e00-\u9fa5]/gi, '').substring(0, 20).trim().replace(/\s+/g, '_');
    const debugPath = path.join(TEMP_PATHS.debug, `wechat-debug-${safeTitle}.html`);
    fs.writeFileSync(debugPath, post.contentHtml, 'utf8');
    log?.(`HTML Output saved to ${debugPath} for inspection.`);
    return validatedDraft();
  }
  if (report) report.stage = 'lookup';
  const apiClient = new WeChatAPIClient(config);
  const drafts = await apiClient.getAllDrafts();
  let duplicate: { mediaId: string; index: number } | undefined;
  for (const draft of drafts) {
    const index = (draft.content?.news_item || []).findIndex((item: { title?: string }) => item.title === prepared.result.post.title);
    if (index >= 0) {
      if (typeof draft.media_id !== 'string' || !draft.media_id.trim()) throw new Error('Matching draft has no usable media_id; no assets uploaded.');
      duplicate = { mediaId: draft.media_id, index };
      break;
    }
  }
  if (duplicate && !options.force && !await promptUser(`Draft with title "${prepared.result.post.title}" already exists. Overwrite? (y/N) `, report ? process.stderr : process.stdout)) {
    log?.('Operation cancelled by user. No assets uploaded.');
    return draftOutcome('cancelled', 'lookup', 'keep_existing', 'USER_CANCELLED', 'The existing draft was kept.');
  }
  if (report) report.stage = 'assets';
  const { post } = await executePreparedPost(prepared, new Uploader(apiClient));
  const article = {
    title: post.title, author: post.author, digest: post.digest, content: post.contentHtml,
    thumb_media_id: post.wechatThumbMediaId, article_type: post.articleType,
    need_open_comment: 0, only_fans_can_comment: 0,
  };
  if (report) report.stage = 'draft';
  if (duplicate) {
    await apiClient.updateDraft(duplicate.mediaId, duplicate.index, article);
    log?.(`\n✅ Success! Draft updated (Media ID: ${duplicate.mediaId}).`);
    return confirmedDraft(duplicate.mediaId, duplicate.index, true);
  } else {
    const mediaId = await apiClient.addDraft([article]);
    log?.(`\n✅ Success! Draft created with Media ID: ${mediaId}`);
    return confirmedDraft(mediaId);
  }
}

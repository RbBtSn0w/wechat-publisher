import fs from 'node:fs';
import path from 'node:path';
import { bindingHash, draftAccountScope } from './draft-binding-store';
import { DirectoryItem } from './directory-receipt';
import { DraftOutcome } from './draft-receipt';
import { replaceStateFile, withStateLock } from './local-state';
import { responseObject } from './write-outcome';
import { AppConfig } from '../types';

interface SubmittedArticle {
  fields: string[];
  fingerprint: string;
}

const materialFields = ['title', 'content', 'article_type', 'author', 'digest', 'thumb_media_id',
  'content_source_url', 'need_open_comment', 'only_fans_can_comment', 'image_info'];

function canonicalValue(value: unknown): unknown {
  if (Array.isArray(value)) return ['array', value.map(canonicalValue)];
  const object = responseObject(value);
  if (object) return ['object', Object.keys(object).sort().map(key => [key, canonicalValue(object[key])])];
  return value;
}

function canonicalField(article: Record<string, unknown>, field: string) {
  const value = Object.hasOwn(article, field) ? article[field] : undefined;
  if (field === 'article_type') return value ?? 'news';
  if (field === 'need_open_comment' || field === 'only_fans_can_comment') {
    if (value === undefined || value === null || value === '0') return 0;
    return value === '1' ? 1 : value;
  }
  if (['author', 'digest', 'thumb_media_id', 'content_source_url'].includes(field)) return value ?? '';
  return canonicalValue(value);
}

function articleFingerprint(article: Record<string, unknown>, fields: string[]) {
  return bindingHash(fields.map(field => [field, canonicalField(article, field)]));
}

function submittedArticles(articles: Record<string, unknown>[]): SubmittedArticle[] {
  return articles.map(article => {
    const fields = [...new Set([...materialFields, ...Object.keys(article)])].sort()
      .filter(field => field !== 'digest' || (typeof article.digest === 'string' && article.digest.trim() !== ''));
    return { fields, fingerprint: articleFingerprint(article, fields) };
  });
}

function validSubmission(value: unknown): value is SubmittedArticle[] | null {
  return value === null || (Array.isArray(value) && value.length > 0 && value.every(record => {
    const item = responseObject(record);
    return item && typeof item.fingerprint === 'string' && /^[a-f0-9]{64}$/.test(item.fingerprint)
      && Array.isArray(item.fields) && item.fields.every(field => typeof field === 'string')
      && item.fields.includes('title') && item.fields.includes('content');
  }));
}

export class BatchCheckpointError extends Error {
  constructor(readonly code: string, message: string) { super(message); }
}

function assertOutside(root: string, state: string) {
  const relative = path.relative(root, state);
  if (!relative || (!path.isAbsolute(relative) && relative !== '..' && !relative.startsWith('..' + path.sep))) {
    throw new BatchCheckpointError('BATCH_CHECKPOINT_LOCATION', 'Keep the checkpoint directory outside all selected draft input directories.');
  }
}

export class BatchCheckpoint {
  private readonly directory: string;
  private readonly file: string;

  constructor(directory: string) {
    this.directory = path.resolve(directory);
    this.file = path.join(this.directory, 'batch-state.json');
  }

  async exclusive<T>(draftRoot: string, action: () => Promise<T>) {
    assertOutside(path.resolve(draftRoot), this.directory);
    return withStateLock(this.directory, () => new BatchCheckpointError(
      'BATCH_CHECKPOINT_BUSY', 'Another process holds the checkpoint. Finish it or inspect the interrupted run.'),
    async () => {
      assertOutside(fs.realpathSync(draftRoot), fs.realpathSync(this.directory));
      return action();
    });
  }

  assertOutsideInputs(directories: string[]) {
    const state = fs.realpathSync(this.directory);
    for (const input of directories) assertOutside(fs.realpathSync(input), state);
  }

  prepare(config: AppConfig, all: boolean, strict: boolean, resume: boolean, items: DirectoryItem[]) {
    const version = bindingHash([1, draftAccountScope(config), all, strict, config.limits,
      items.map(({ directory, source }) => [directory, source])]);
    let submissions: (SubmittedArticle[] | null)[] = items.map(() => null);
    const persist = (pending?: { item: DirectoryItem; outcome: DraftOutcome; articles?: Record<string, unknown>[] }) => {
      if (pending) submissions[items.indexOf(pending.item)] = pending.articles ? submittedArticles(pending.articles) : null;
      try {
        replaceStateFile(this.file, {
          schemaVersion: 1, version, submissions,
          items: pending ? items.map(item => item === pending.item ? { ...item, ...pending.outcome } : item) : items,
        });
      } catch {
        throw new BatchCheckpointError('BATCH_CHECKPOINT_FAILED', 'The checkpoint could not be saved. Inspect its previous state before resuming.');
      }
    };
    let data: Record<string, unknown> | null = null;
    try { data = responseObject(JSON.parse(fs.readFileSync(this.file, 'utf8'))); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
        throw new BatchCheckpointError('BATCH_CHECKPOINT_INVALID', 'Preserve the existing checkpoint and verify it before resuming.');
      }
    }
    if (!data && fs.existsSync(this.file)) {
      throw new BatchCheckpointError('BATCH_CHECKPOINT_INVALID', 'Preserve the existing checkpoint and verify it before resuming.');
    }
    if (Boolean(data) !== resume) {
      throw new BatchCheckpointError(resume ? 'BATCH_CHECKPOINT_MISSING' : 'BATCH_CHECKPOINT_EXISTS',
        resume ? 'Choose the checkpoint from the original run.' : 'Use --resume to continue the existing checkpoint.');
    }
    if (data) {
      if (data.schemaVersion !== 1 || data.version !== version) {
        throw new BatchCheckpointError('BATCH_CHECKPOINT_CONFLICT', 'The account, selected inputs or media differ from the recorded batch.');
      }
      if (!Array.isArray(data.items) || data.items.length !== items.length
        || !data.items.every((value, index) => matchesCheckpointItem(value, items[index]))) {
        throw new BatchCheckpointError('BATCH_CHECKPOINT_INVALID', 'Preserve the existing checkpoint and verify its recorded outcomes.');
      }
      if (data.submissions !== undefined) {
        if (!Array.isArray(data.submissions) || data.submissions.length !== items.length || !data.submissions.every(validSubmission)) {
          throw new BatchCheckpointError('BATCH_CHECKPOINT_INVALID', 'Preserve the checkpoint and verify its recorded submission evidence.');
        }
        submissions = data.submissions;
      }
      data.items.forEach(({ status, stage, draft, diagnostics, nextAction }, index) => {
        Object.assign(items[index], { status, stage, draft, diagnostics, nextAction });
      });
    } else persist();
    return { persist, matchesSubmission: (item: DirectoryItem, observed: unknown) => {
      const submitted = submissions[items.indexOf(item)];
      return submitted && Array.isArray(observed) && submitted.length === observed.length
        && submitted.every(({ fields, fingerprint }, index) => {
          const article = responseObject(observed[index]);
          return article && articleFingerprint(article, fields) === fingerprint;
        });
    } };
  }
}

function matchesCheckpointItem(value: unknown, expected: DirectoryItem) {
  const item = responseObject(value);
  if (!item || item.directory !== expected.directory || item.account !== expected.account
    || bindingHash(item.source) !== bindingHash(expected.source)
    || !Array.isArray(item.diagnostics) || typeof item.nextAction !== 'string'
    || typeof item.stage !== 'string' || !['preflight', 'lookup', 'assets', 'draft'].includes(item.stage)) return false;
  if (item.status === 'created') {
    const draft = responseObject(item.draft);
    return Boolean(item.stage === 'draft' && draft && typeof draft.mediaId === 'string' && draft.mediaId.trim() && draft.index === 0);
  }
  return item.draft === null && typeof item.status === 'string'
    && ['unattempted', 'uncertain', 'rejected', 'failed', 'preflight_failed'].includes(item.status);
}

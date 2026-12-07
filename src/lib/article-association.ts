import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { contentIdPattern } from './draft-binding-store';
import { ReceiptDiagnostic } from './draft-receipt';
import { replaceStateFile, withStateLock } from './local-state';
import { responseObject } from './write-outcome';

interface ArticleIdentity { biz: string; mid: string; index: number }
interface SourceVersion { path: string; sha256: string }
interface DraftReference { mediaId: string; index: number; bindingVersion: string }

export interface ArticleAssociation {
  schemaVersion: 1;
  status: 'linked';
  taskId: string;
  contentId: string;
  account: string;
  source: SourceVersion;
  revision: string;
  article: { url: string; identity: ArticleIdentity; verification: 'user_confirmed' };
  draft: DraftReference | null;
  analysis: { destination: string | null; dataStatus: 'unknown' };
  diagnostics: ReceiptDiagnostic[];
  nextAction: 'review_article' | 'open_analysis_destination';
}

export interface ArticleAssociationOptions {
  accountId?: string;
  articleUrl?: string;
  confirm?: boolean;
  expectedRevision?: string;
  associationDir?: string;
  analysisDestination?: string;
  draftReceipt?: string;
}

export class ArticleAssociationError extends Error {
  constructor(readonly code: string, message: string) { super(message); }
}

const sha256Pattern = /^[a-f0-9]{64}$/;
const revisionPattern = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const validId = (value: unknown): value is string => typeof value === 'string' && contentIdPattern.test(value);
const validHash = (value: unknown): value is string => typeof value === 'string' && sha256Pattern.test(value);

function fail(code: string, message: string): never { throw new ArticleAssociationError(code, message); }

function readJSON(file: string, limit?: number) {
  if (!fs.lstatSync(file).isFile()) throw new Error('Invalid file');
  const descriptor = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
  try {
    const stat = fs.fstatSync(descriptor);
    if (!stat.isFile() || (limit !== undefined && stat.size > limit)) throw new Error('Invalid file');
    const bytes = fs.readFileSync(descriptor);
    if (limit !== undefined && bytes.length > limit) throw new Error('Invalid file');
    const value = responseObject(JSON.parse(bytes.toString('utf8')));
    if (!value) throw new Error('Invalid object');
    return value;
  } finally { fs.closeSync(descriptor); }
}

function readInputObject(file: string) {
  try { return readJSON(file, 1024 * 1024); }
  catch { return fail('ARTICLE_INPUT_INVALID', 'Choose a readable JSON object no larger than 1 MiB.'); }
}

export function publicArticle(url: string | undefined): ArticleAssociation['article'] {
  try {
    if (!url) throw new Error('Missing URL');
    const parsed = new URL(url);
    if (parsed.protocol !== 'https:' || parsed.hostname !== 'mp.weixin.qq.com' || parsed.port
      || parsed.username || parsed.password || parsed.pathname !== '/s') throw new Error('Unsupported URL');
    for (const key of ['__biz', 'mid', 'idx', 'sn']) {
      if (parsed.searchParams.getAll(key).length !== 1) throw new Error('Missing or repeated identity');
    }
    const biz = parsed.searchParams.get('__biz')!;
    const mid = parsed.searchParams.get('mid')!;
    const indexText = parsed.searchParams.get('idx')!;
    const sn = parsed.searchParams.get('sn')!;
    const index = Number(indexText);
    if (!/^[A-Za-z0-9_+/=-]{1,256}$/.test(biz) || !/^[1-9][0-9]{0,19}$/.test(mid)
      || !/^[1-9][0-9]*$/.test(indexText) || !Number.isSafeInteger(index) || !/^[a-fA-F0-9]{32}$/.test(sn)) {
      throw new Error('Invalid identity');
    }
    const canonical = new URL('https://mp.weixin.qq.com/s');
    canonical.searchParams.set('__biz', biz);
    canonical.searchParams.set('mid', mid);
    canonical.searchParams.set('idx', String(index));
    canonical.searchParams.set('sn', sn.toLowerCase());
    return { url: canonical.toString(), identity: { biz, mid, index }, verification: 'user_confirmed' };
  } catch {
    return fail('ARTICLE_URL_INVALID', 'Use the full HTTPS mp.weixin.qq.com/s link containing __biz, mid, idx and sn. Resolve a short link in your browser first.');
  }
}

function analysisDestination(value: string | undefined): string | null {
  if (value === undefined) return null;
  try {
    const url = new URL(value);
    if (url.protocol !== 'https:' || url.username || url.password) throw new Error('Unsupported destination');
    return url.toString();
  } catch { return fail('ARTICLE_DESTINATION_INVALID', 'Choose an HTTPS analysis destination without embedded credentials.'); }
}

function draftReference(file: string | undefined, contentId: string, account: string, source: SourceVersion): DraftReference | null {
  if (file === undefined) return null;
  const receipt = readInputObject(file);
  const binding = responseObject(receipt.binding);
  const draftSource = responseObject(receipt.source);
  if (receipt.schemaVersion !== 1 || receipt.account !== account || draftSource?.sha256 !== source.sha256
    || (typeof receipt.status !== 'string' || !['created', 'updated', 'validated'].includes(receipt.status))
    || !binding || binding.contentId !== contentId || binding.state !== 'current'
    || !validHash(binding.version) || binding.confirmedVersion !== binding.version
    || typeof binding.mediaId !== 'string' || !binding.mediaId.trim()
    || typeof binding.index !== 'number' || !Number.isSafeInteger(binding.index) || binding.index < 0) {
    return fail('ARTICLE_DRAFT_MISMATCH', 'Choose the confirmed binding receipt for this account, content ID and manuscript version.');
  }
  return { mediaId: binding.mediaId, index: binding.index, bindingVersion: binding.version };
}

function validAssociation(value: unknown): value is ArticleAssociation {
  const item = responseObject(value);
  const source = responseObject(item?.source);
  const article = responseObject(item?.article);
  const analysis = responseObject(item?.analysis);
  const draft = responseObject(item?.draft);
  if (!item || item.schemaVersion !== 1 || item.status !== 'linked'
    || !validId(item.taskId) || !validId(item.contentId) || !validId(item.account)
    || typeof item.revision !== 'string' || !revisionPattern.test(item.revision)
    || typeof source?.path !== 'string' || !path.isAbsolute(source.path) || !validHash(source.sha256)
    || typeof article?.url !== 'string' || article.verification !== 'user_confirmed'
    || !analysis || analysis.dataStatus !== 'unknown' || !Array.isArray(item.diagnostics)
    || (typeof item.nextAction !== 'string' || !['review_article', 'open_analysis_destination'].includes(item.nextAction))) return false;
  try {
    if (JSON.stringify(publicArticle(article.url)) !== JSON.stringify(article)) return false;
    if (analysis.destination !== null && (typeof analysis.destination !== 'string'
      || analysisDestination(analysis.destination) !== analysis.destination)) return false;
  } catch { return false; }
  return item.draft === null || Boolean(draft && typeof draft.mediaId === 'string' && draft.mediaId.trim()
    && typeof draft.index === 'number' && Number.isSafeInteger(draft.index) && draft.index >= 0 && validHash(draft.bindingVersion));
}

function readAssociationStore(file: string): { entries: ArticleAssociation[]; history: ArticleAssociation[] } {
  let stored: Record<string, unknown>;
  try { stored = readJSON(file); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { entries: [], history: [] };
    return fail('ARTICLE_STORE_INVALID', 'Preserve the association file and inspect its format before continuing.');
  }
  if (stored.schemaVersion !== 1 || !Array.isArray(stored.entries) || !stored.entries.every(validAssociation)
    || !Array.isArray(stored.history) || !stored.history.every(validAssociation)
    || new Set(stored.entries.map(item => JSON.stringify([item.account, item.contentId]))).size !== stored.entries.length) {
    return fail('ARTICLE_STORE_INVALID', 'Preserve the association file and inspect its format before continuing.');
  }
  return { entries: stored.entries, history: stored.history };
}

function sameArticle(left: ArticleAssociation, right: ArticleAssociation) {
  return left.account === right.account && JSON.stringify(left.article.identity) === JSON.stringify(right.article.identity);
}

function sameAssociation(left: ArticleAssociation, right: ArticleAssociation) {
  return JSON.stringify({ ...left, revision: '' }) === JSON.stringify({ ...right, revision: '' });
}

export async function linkArticle(briefPath: string, options: ArticleAssociationOptions): Promise<ArticleAssociation> {
  if (!options.confirm) fail('ARTICLE_CONFIRMATION_REQUIRED', 'Review the live article, publishing account and manuscript version, then use --confirm to record your confirmation.');
  const brief = readInputObject(briefPath);
  const manuscript = responseObject(brief.manuscript);
  if (brief.schemaVersion !== 1 || !validId(brief.taskId) || !validId(brief.contentId)
    || typeof brief.goal !== 'string' || !brief.goal.trim() || (typeof brief.completion !== 'string' || !['draft', 'preview', 'export'].includes(brief.completion))
    || !manuscript || typeof manuscript.path !== 'string' || !path.isAbsolute(manuscript.path) || !validHash(manuscript.sha256)) {
    fail('ARTICLE_BRIEF_INVALID', 'Choose a v1 handoff brief with a task, content ID and the published manuscript path and SHA-256.');
  }
  if (!validId(options.accountId)) fail('ARTICLE_ACCOUNT_REQUIRED', 'Specify the public AppID of the account that published the selected article.');
  if (options.expectedRevision !== undefined && !revisionPattern.test(options.expectedRevision)) {
    fail('ARTICLE_REVISION_CONFLICT', 'Use the current association revision before correcting an existing record.');
  }
  const source = { path: manuscript.path, sha256: manuscript.sha256 };
  try {
    const descriptor = fs.openSync(source.path, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
    try {
      if (!fs.fstatSync(descriptor).isFile() || createHash('sha256').update(fs.readFileSync(descriptor)).digest('hex') !== source.sha256) throw new Error('Version mismatch');
    } finally { fs.closeSync(descriptor); }
  } catch { fail('ARTICLE_SOURCE_MISMATCH', 'Restore the published manuscript version or update the brief to the version you verified.'); }
  const destination = analysisDestination(options.analysisDestination);
  const candidate: ArticleAssociation = {
    schemaVersion: 1, status: 'linked', taskId: brief.taskId, contentId: brief.contentId, account: options.accountId,
    source, revision: randomUUID(), article: publicArticle(options.articleUrl),
    draft: draftReference(options.draftReceipt, brief.contentId, options.accountId, source),
    analysis: { destination, dataStatus: 'unknown' }, diagnostics: [],
    nextAction: destination ? 'open_analysis_destination' : 'review_article',
  };
  const directory = path.resolve(options.associationDir || path.join(process.env.XDG_STATE_HOME || path.join(os.homedir(), '.local', 'state'), 'wechat-publisher', 'article-associations'));
  if (options.associationDir !== undefined && !options.associationDir.trim()) fail('ARTICLE_INPUT_INVALID', 'Choose a nonempty association directory.');
  return withStateLock(directory, () => new ArticleAssociationError('ARTICLE_STORE_BUSY', 'Wait for the other association operation to finish.'), async () => {
    const file = path.join(directory, 'articles.json');
    const data = readAssociationStore(file);
    const current = data.entries.find(item => item.contentId === candidate.contentId && item.account === candidate.account);
    if (current && sameAssociation(current, candidate)) return current;
    if (data.entries.some(item => sameArticle(item, candidate) && item.contentId !== candidate.contentId)) {
      fail('ARTICLE_ALREADY_LINKED', 'This account and article position are linked to another content ID. Inspect that record before correcting the association.');
    }
    if (current ? current.revision !== options.expectedRevision : options.expectedRevision !== undefined) {
      fail('ARTICLE_REVISION_CONFLICT', 'Use the current association revision before correcting an existing record.');
    }
    if (current) data.history.push(current);
    const entries = data.entries.filter(item => item !== current);
    entries.push(candidate);
    replaceStateFile(file, { schemaVersion: 1, entries, history: data.history });
    return candidate;
  });
}

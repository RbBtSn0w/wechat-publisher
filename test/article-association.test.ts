import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { expect, test } from 'vitest';
import { runCli } from './helpers/receipt-cli';
import { ArticleAssociationError, linkArticle, publicArticle } from '../src/lib/article-association';

const articleUrl = 'https://mp.weixin.qq.com/s?__biz=c3ludGhldGlj&mid=123&idx=2&sn=0123456789abcdef0123456789abcdef';

test('public article association requires confirmation and survives a new process', async () => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'wechat-article-')));
  try {
    const source = path.join(root, 'article.md');
    fs.writeFileSync(source, '# Same title\nSynthetic content.\n');
    const brief = { schemaVersion: 1, taskId: 'task-1', contentId: 'story-1', goal: 'Synthetic article', completion: 'draft',
      manuscript: { path: source, sha256: createHash('sha256').update(fs.readFileSync(source)).digest('hex') } };
    fs.writeFileSync(path.join(root, 'brief.json'), JSON.stringify(brief));
    const args = ['link-article', 'brief.json', '--account-id', 'account-1', '--article-url', articleUrl, '--association-dir', 'associations'];
    const unconfirmed = await runCli(root, args);
    expect(unconfirmed.code, unconfirmed.stderr).toBe(1);
    expect(JSON.parse(unconfirmed.stdout).diagnostics[0].code).toBe('ARTICLE_CONFIRMATION_REQUIRED');
    const linked = await runCli(root, [...args, '--confirm']);
    expect(linked.code, linked.stderr).toBe(0);
    const receipt = JSON.parse(linked.stdout);
    expect(receipt).toMatchObject({ schemaVersion: 1, status: 'linked', taskId: 'task-1', contentId: 'story-1',
      source: brief.manuscript, account: 'account-1', draft: null, nextAction: 'review_article',
      article: { identity: { biz: 'c3ludGhldGlj', mid: '123', index: 2 }, verification: 'user_confirmed' },
      analysis: { destination: null, dataStatus: 'unknown' } });
    const duplicate = await runCli(root, [...args, '--confirm']);
    expect(duplicate.code, duplicate.stderr).toBe(0);
    expect(JSON.parse(duplicate.stdout)).toEqual(receipt);
    const changedArgs = args.map(value => value === articleUrl ? articleUrl.replace('idx=2', 'idx=1') : value);
    const conflict = await runCli(root, [...changedArgs, '--confirm']);
    expect(JSON.parse(conflict.stdout).diagnostics[0].code).toBe('ARTICLE_REVISION_CONFLICT');
    const corrected = await runCli(root, [...changedArgs, '--confirm', '--expected-revision', receipt.revision,
      '--analysis-destination', 'https://analysis.example/articles']);
    expect(corrected.code, corrected.stderr).toBe(0);
    const updated = JSON.parse(corrected.stdout);
    expect(updated).toMatchObject({ status: 'linked', article: { identity: { index: 1 } },
      analysis: { destination: 'https://analysis.example/articles', dataStatus: 'unknown' }, nextAction: 'open_analysis_destination' });
    expect(updated.revision).not.toBe(receipt.revision);
    const ledger = JSON.parse(fs.readFileSync(path.join(root, 'associations', 'articles.json'), 'utf8'));
    expect(ledger.entries).toHaveLength(1);
    expect(ledger.history).toHaveLength(1);
    expect(ledger.history[0]).toEqual(receipt);
    expect(fs.readFileSync(source, 'utf8')).toBe('# Same title\nSynthetic content.\n');
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
}, 30000);


function setup() {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'wechat-article-unit-')));
  const manuscript = path.join(root, 'article.md');
  fs.writeFileSync(manuscript, '# Same title\nSynthetic content.\n');
  const brief = { schemaVersion: 1, taskId: 'task-1', contentId: 'story-1', goal: 'Synthetic article', completion: 'draft',
    manuscript: { path: manuscript, sha256: createHash('sha256').update(fs.readFileSync(manuscript)).digest('hex') } };
  const briefPath = path.join(root, 'brief.json');
  fs.writeFileSync(briefPath, JSON.stringify(brief));
  return { root, brief, briefPath, options: { confirm: true, accountId: 'account-1', articleUrl, associationDir: path.join(root, 'associations') },
    cleanup: () => fs.rmSync(root, { recursive: true, force: true }) };
}

test.each([
  'https://mp.weixin.qq.com/s/short-slug',
  articleUrl.replace('https:', 'http:'),
  articleUrl.replace('mp.weixin.qq.com', 'mp.weixin.qq.com.evil.example'),
  articleUrl + '&idx=3',
  articleUrl.replace('idx=2', 'idx=0'),
  articleUrl.replace('mid=123', 'mid=oops'),
  articleUrl.replace('https://', 'https://user:password@'),
])('rejects unsupported or ambiguous public links %s', url => {
  expect(() => publicArticle(url)).toThrow(ArticleAssociationError);
});

test('changing manuscript bytes cannot associate an unverified source version', async () => {
  const s = setup();
  try {
    fs.appendFileSync(s.brief.manuscript.path, 'New version.');
    await expect(linkArticle(s.briefPath, s.options)).rejects.toMatchObject({ code: 'ARTICLE_SOURCE_MISMATCH' });
    expect(fs.existsSync(s.options.associationDir)).toBe(false);
  } finally { s.cleanup(); }
});

test('public identity is independent of titles and scoped to the explicit account', async () => {
  const s = setup();
  try {
    const first = await linkArticle(s.briefPath, s.options);
    const secondAccount = await linkArticle(s.briefPath, { ...s.options, accountId: 'account-2' });
    expect(secondAccount.account).toBe('account-2');
    expect(secondAccount.revision).not.toBe(first.revision);
    const secondBrief = { ...s.brief, contentId: 'same-title-different-story', taskId: 'task-2' };
    fs.writeFileSync(s.briefPath, JSON.stringify(secondBrief));
    await expect(linkArticle(s.briefPath, s.options)).rejects.toMatchObject({ code: 'ARTICLE_ALREADY_LINKED' });
    const secondSlot = await linkArticle(s.briefPath, { ...s.options, articleUrl: articleUrl.replace('idx=2', 'idx=1') });
    expect(secondSlot.contentId).toBe('same-title-different-story');
    expect(secondSlot.article.identity.index).toBe(1);
    expect(JSON.parse(fs.readFileSync(path.join(s.options.associationDir, 'articles.json'), 'utf8')).entries).toHaveLength(3);
  } finally { s.cleanup(); }
});

test('a confirmed draft receipt supplies a separate zero-based draft reference', async () => {
  const s = setup();
  try {
    const file = path.join(s.root, 'draft-receipt.json');
    const version = 'a'.repeat(64);
    const draftReceipt = { schemaVersion: 1, status: 'updated', account: 'account-1', source: s.brief.manuscript,
      binding: { contentId: 'story-1', state: 'current', version, confirmedVersion: version, mediaId: 'draft-group', index: 1 } };
    fs.writeFileSync(file, JSON.stringify(draftReceipt));
    const result = await linkArticle(s.briefPath, { ...s.options, draftReceipt: file });
    expect(result.draft).toEqual({ mediaId: 'draft-group', index: 1, bindingVersion: version });
    expect(result.article.identity.index).toBe(2);
    expect(result.analysis.dataStatus).toBe('unknown');
    for (const modified of [
      { ...draftReceipt, status: 'uncertain' },
      { ...draftReceipt, account: 'account-2' },
      { ...draftReceipt, source: { ...s.brief.manuscript, sha256: 'b'.repeat(64) } },
      { ...draftReceipt, binding: { ...draftReceipt.binding, contentId: 'another-story' } },
      { ...draftReceipt, binding: { ...draftReceipt.binding, state: 'write_pending' } },
    ]) {
      fs.writeFileSync(file, JSON.stringify(modified));
      await expect(linkArticle(s.briefPath, { ...s.options, draftReceipt: file })).rejects.toMatchObject({ code: 'ARTICLE_DRAFT_MISMATCH' });
    }
  } finally { s.cleanup(); }
});

test('a growing association history can pass the public JSON input limit', async () => {
  const s = setup();
  try {
    const first = await linkArticle(s.briefPath, s.options);
    const ledger = path.join(s.options.associationDir, 'articles.json');
    const history = Array.from({ length: 1800 }, (_, index) => ({
      ...first,
      revision: '00000000-0000-4000-8000-' + String(index).padStart(12, '0'),
      analysis: { destination: 'https://analysis.example/articles/' + 'a'.repeat(100), dataStatus: 'unknown' },
      nextAction: 'open_analysis_destination',
    }));
    fs.writeFileSync(ledger, JSON.stringify({ schemaVersion: 1, entries: [first], history }));
    expect(fs.statSync(ledger).size).toBeGreaterThan(1024 * 1024);
    expect(await linkArticle(s.briefPath, s.options)).toEqual(first);
    const corrected = await linkArticle(s.briefPath, { ...s.options,
      articleUrl: articleUrl.replace('idx=2', 'idx=1'), expectedRevision: first.revision });
    expect(corrected.article.identity.index).toBe(1);
    const updated = JSON.parse(fs.readFileSync(ledger, 'utf8'));
    expect(updated.entries).toEqual([corrected]);
    expect(updated.history.at(-1)).toEqual(first);
    expect(updated.history).toHaveLength(history.length + 1);
    fs.writeFileSync(s.briefPath, JSON.stringify({ ...s.brief, goal: 'a'.repeat(1024 * 1024) }));
    await expect(linkArticle(s.briefPath, s.options)).rejects.toMatchObject({ code: 'ARTICLE_INPUT_INVALID' });
    expect(JSON.parse(fs.readFileSync(ledger, 'utf8'))).toEqual(updated);
  } finally { s.cleanup(); }
});

test('a stale correction and damaged ledger cannot overwrite the recorded association', async () => {
  const s = setup();
  try {
    const first = await linkArticle(s.briefPath, s.options);
    const file = path.join(s.options.associationDir, 'articles.json');
    const saved = fs.readFileSync(file, 'utf8');
    await expect(linkArticle(s.briefPath, { ...s.options, articleUrl: articleUrl.replace('idx=2', 'idx=1'),
      expectedRevision: '00000000-0000-0000-0000-000000000000' })).rejects.toMatchObject({ code: 'ARTICLE_REVISION_CONFLICT' });
    expect(fs.readFileSync(file, 'utf8')).toBe(saved);
    fs.writeFileSync(file, JSON.stringify({ schemaVersion: 9, entries: [first], history: [] }));
    await expect(linkArticle(s.briefPath, s.options)).rejects.toMatchObject({ code: 'ARTICLE_STORE_INVALID' });
  } finally { s.cleanup(); }
});

test('analysis stays optional and rejects a credential-bearing destination', async () => {
  const s = setup();
  try {
    await expect(linkArticle(s.briefPath, { ...s.options, analysisDestination: 'https://user:password@analysis.example/' }))
      .rejects.toMatchObject({ code: 'ARTICLE_DESTINATION_INVALID' });
    expect(fs.existsSync(s.options.associationDir)).toBe(false);
    const linked = await linkArticle(s.briefPath, s.options);
    expect(linked.analysis).toEqual({ destination: null, dataStatus: 'unknown' });
    expect(linked.nextAction).toBe('review_article');
  } finally { s.cleanup(); }
});

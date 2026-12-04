import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { runCli } from './helpers/receipt-cli';

const fixtures = path.join(__dirname, '../docs/fixtures/handoff-v1');
const article = path.join(__dirname, '../docs/fixtures/export-result-v1/article.md');
const sha256 = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');

function fixture<T>(name: string): T {
  return JSON.parse(fs.readFileSync(path.join(fixtures, name + '.json'), 'utf8'));
}

type Brief = {
  taskId: string;
  contentId: string;
  workspacePath: string;
  goal: string;
  completion: 'preview';
  manuscript?: { path: string; sha256: string };
  analysis?: { coverage: { status: string; limitations: string[] } };
};

type PreviewResult = {
  schemaVersion: 1;
  taskId: string;
  contentId: string;
  completion: 'preview';
  manuscript: { path: string; sha256: string };
  receipt: {
    schemaVersion: 1;
    status: 'exported' | 'failed';
    source: { path: string; sha256: string | null };
    artifact: { path: string; sha256: string } | null;
    diagnostics: { code: string }[];
    nextAction: string;
  };
};

describe('public handoff compatibility fixtures', () => {
  it('keeps the same task and coverage when an analysis brief gains a saved manuscript', () => {
    const start = fixture<Brief>('analysis-start');
    const saved = fixture<Brief>('analysis-preview');
    expect(start.manuscript).toBeUndefined();
    expect(saved).toEqual({ ...start, manuscript: saved.manuscript });
    expect(saved.analysis?.coverage).toEqual({
      status: 'partial',
      limitations: ['Share counts were unavailable.'],
    });
    const standalone = fixture<Brief>('standalone-preview');
    expect(standalone.taskId).not.toBe(saved.taskId);
    expect(standalone.contentId).not.toBe(saved.contentId);
    expect(standalone.manuscript).toEqual(saved.manuscript);
    expect(saved.manuscript?.sha256).toBe(sha256(fs.readFileSync(article)));
  });

  it.each([
    ['analysis-preview', 'analysis-preview-result'],
    ['standalone-preview', 'standalone-preview-result'],
  ])('exports %s using the public contract and reopens the receipt artifact', async (briefName, resultName) => {
    const brief = fixture<Brief>(briefName);
    const expected = fixture<PreviewResult>(resultName);
    const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'wechat-brief-')));
    try {
      if (briefName === 'standalone-preview') expect(brief.analysis).toBeUndefined();
      expect(expected).toMatchObject({
        taskId: brief.taskId, contentId: brief.contentId, completion: brief.completion, manuscript: brief.manuscript,
      });
      const localPath = (publicPath: string) => path.join(root, path.relative(brief.workspacePath, publicPath));
      const source = localPath(brief.manuscript!.path);
      const artifact = localPath(expected.receipt.artifact!.path);
      fs.copyFileSync(article, source);
      expect(sha256(fs.readFileSync(source))).toBe(brief.manuscript!.sha256);

      const run = await runCli(root, ['export', source, '--output', artifact, '--json']);
      expect(run.code).toBe(0);
      const receipt: PreviewResult['receipt'] = JSON.parse(run.stdout);
      expect(receipt).toEqual({
        ...expected.receipt,
        source: { ...expected.receipt.source, path: source },
        artifact: { ...expected.receipt.artifact, path: artifact },
      });
      const firstRead = fs.readFileSync(receipt.artifact!.path);
      const html = new TextDecoder('utf-8', { fatal: true }).decode(firstRead);
      expect(html).toContain('春日观察');
      expect(html).toContain('The source provides no share count.');
      expect(sha256(firstRead)).toBe(receipt.artifact!.sha256);
      expect(sha256(fs.readFileSync(receipt.artifact!.path))).toBe(receipt.artifact!.sha256);
      expect(sha256(fs.readFileSync(source))).toBe(brief.manuscript!.sha256);

      if (briefName === 'analysis-preview') {
        const failed = fixture<PreviewResult>('analysis-preview-failed-result');
        expect(failed).toMatchObject({
          taskId: brief.taskId, contentId: brief.contentId, completion: brief.completion, manuscript: brief.manuscript,
        });
        const moved = path.join(root, 'moved.md');
        fs.renameSync(source, moved);
        const retry = await runCli(root, ['export', source, '--output', artifact, '--json']);
        expect(retry.code).toBe(1);
        expect(JSON.parse(retry.stdout)).toEqual({
          ...failed.receipt, source: { ...failed.receipt.source, path: source },
        });
        expect(fs.readFileSync(artifact)).toEqual(firstRead);
        expect(sha256(fs.readFileSync(moved))).toBe(brief.manuscript!.sha256);
      }
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});

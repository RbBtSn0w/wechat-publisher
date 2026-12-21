import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { copyRichTextToClipboard } from '../src/lib/clipboard';
import {
  FormulaRenderer as SdkFormulaRenderer,
  MermaidRenderer as SdkMermaidRenderer,
} from '@rbbtsn0w/wechat-markdown';
import { MermaidRenderer } from '../src/lib/mermaid-renderer';

vi.mock('../src/lib/clipboard', () => ({
  copyRichTextToClipboard: vi.fn(async () => ({ success: true, platform: 'darwin' })),
}));
import { exportCommand, exportResult } from '../src/commands/export';
import { createHash } from 'node:crypto';
import fs from 'fs';
import path from 'path';
import os from 'os';
import { randomUUID } from 'crypto';
import sharp from 'sharp';

describe('exportCommand', () => {
  let tmpDir: string;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wechat-pub-export-test-'));
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
    vi.restoreAllMocks();
    vi.mocked(copyRichTextToClipboard).mockClear();
    process.exitCode = 0;
  });

  it.each([
    { file: 'ok', copied: true, status: 'copied', nextAction: 'paste_into_editor' },
    { file: 'none', copied: false, status: 'failed', nextAction: 'export_to_file' },
    { file: 'ok', copied: false, status: 'partial', nextAction: 'open_preview' },
    { file: 'bad', copied: true, status: 'partial', nextAction: 'paste_into_editor' },
    { file: 'bad', copied: false, status: 'failed', nextAction: 'correct_input_or_output' },
  ])('reports the two destination outcomes ($file, $copied)', async row => {
    const source = path.join(tmpDir, 'article.md');
    const bytes = Buffer.from('# Receipt\n');
    fs.writeFileSync(source, bytes);
    const output = row.file === 'none' ? undefined : row.file === 'bad' ? source : path.join(tmpDir, 'preview.html');
    vi.mocked(copyRichTextToClipboard).mockResolvedValueOnce({ success: row.copied, platform: 'darwin' });
    const receipt = await exportResult(source, { output, clip: true });
    expect(receipt).toMatchObject({
      schemaVersion: 2, status: row.status, nextAction: row.nextAction,
      source: { path: source, sha256: createHash('sha256').update(bytes).digest('hex') },
      clipboard: { status: row.copied ? 'confirmed' : 'failed', platform: 'darwin' },
    });
    expect(copyRichTextToClipboard).toHaveBeenCalledTimes(1);
    if (row.file === 'ok') expect(receipt.artifact?.sha256).toBe(createHash('sha256').update(fs.readFileSync(output!)).digest('hex'));
    else expect(receipt.artifact).toBeNull();
    expect(receipt.diagnostics.map(item => item.code)).toEqual([
      ...(row.file === 'bad' ? ['OUTPUT_ERROR'] : []), ...(row.copied ? [] : ['CLIPBOARD_ERROR']),
    ]);
    expect(fs.readFileSync(source)).toEqual(bytes);
  });

  it('retains a confirmed preview if the clipboard backend throws', async () => {
    const source = path.join(tmpDir, 'article.md');
    const output = path.join(tmpDir, 'preview.html');
    fs.writeFileSync(source, 'Synthetic article');
    const stderr = vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.mocked(copyRichTextToClipboard).mockRejectedValueOnce(new Error('Clipboard backend unavailable'));
    const receipt = await exportResult(source, { clip: true, output });
    expect(receipt).toMatchObject({ status: 'partial', artifact: { path: output }, clipboard: { status: 'failed' } });
    expect(receipt.diagnostics.map(item => item.code)).toEqual(['CLIPBOARD_ERROR']);
    expect(stderr).toHaveBeenCalledWith('Failed to copy rich-text to clipboard: Clipboard backend unavailable');
  });

  it('reports the clipboard failure reason on stderr without adding it to the receipt', async () => {
    const source = path.join(tmpDir, 'article.md');
    fs.writeFileSync(source, 'Synthetic article');
    const stderr = vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.mocked(copyRichTextToClipboard).mockResolvedValueOnce({
      success: false,
      platform: 'darwin',
      error: 'osascript exited with code 42',
    });
    const receipt = await exportResult(source, { clip: true });
    expect(receipt.diagnostics).toEqual([{
      severity: 'error',
      code: 'CLIPBOARD_ERROR',
      message: 'Rich-text copy failed. Export an HTML file or check clipboard support.',
    }]);
    expect(stderr).toHaveBeenCalledWith('Failed to copy rich-text to clipboard: osascript exited with code 42');
  });

  it('leaves the clipboard untouched when preflight fails', async () => {
    const source = path.join(tmpDir, 'bad.md');
    fs.writeFileSync(source, '[TODO]');
    const receipt = await exportResult(source, { clip: true, strict: true });
    expect(receipt).toMatchObject({ status: 'failed', clipboard: { status: 'unattempted' } });
    expect(copyRichTextToClipboard).not.toHaveBeenCalled();
  });

  it('identifies the exact preview when the same manuscript is exported again with a different image', async () => {
    const source = path.join(tmpDir, 'article.md');
    const output = path.join(tmpDir, 'article preview.html');
    const image = path.join(tmpDir, 'photo.png');
    fs.writeFileSync(source, '# 季节笔记\n\n![Photo](photo.png)\n');
    const sourceHash = createHash('sha256').update(fs.readFileSync(source)).digest('hex');
    const outputHashes = [];

    for (const background of ['white', 'black']) {
      await sharp({ create: { width: 2, height: 2, channels: 3, background } }).png().toFile(image);
      const receipt = await exportResult(source, { output });
      const outputHash = createHash('sha256').update(fs.readFileSync(output)).digest('hex');
      expect(receipt.status).toBe('exported');
      expect(receipt.source).toEqual({ path: source, sha256: sourceHash });
      expect(receipt.artifact).toEqual({ path: output, sha256: outputHash });
      outputHashes.push(outputHash);
    }
    expect(outputHashes[0]).not.toBe(outputHashes[1]);

    fs.unlinkSync(image);
    const failure = await exportResult(source, { output });
    expect(failure.status).toBe('failed');
    expect(failure.artifact).toBeNull();
    expect(createHash('sha256').update(fs.readFileSync(output)).digest('hex')).toBe(outputHashes[1]);
  });

  it.each(['markdown', 'draft'])('preserves highlighted token spacing in %s file and clipboard exports', async mode => {
    const output = path.join(tmpDir, 'code.html');
    let source = tmpDir;
    if (mode === 'markdown') {
      source = path.join(tmpDir, 'post.md');
      fs.writeFileSync(source, '中文正文显示正常。\n\n```swift\nclass CanvasNodeView: UIView {\n    func refreshBorder() {\n        print("hello world")\n    }\n}\n```');
    } else {
      fs.writeFileSync(path.join(tmpDir, 'draft.json'), JSON.stringify({
        articles: [{ article_type: 'newspic', title: 'Code', content: '<p>中文正文显示正常。</p><pre title="a > b"><code><span>class</span> <span>CanvasNodeView</span><br>    <span>func</span> <span>refreshBorder</span>() {<br><span>print</span>(<span>"hello world"</span>)<br>}</code></pre>' }],
      }));
    }

    await exportCommand(source, { output, clip: true, strict: true });

    const html = fs.readFileSync(output, 'utf8');
    expect(html).toMatch(/class<\/span>(?:&nbsp;|\u00a0)<span/);
    expect(html).toMatch(/func<\/span>(?:&nbsp;|\u00a0)<span/);
    expect(html).toContain('hello world');
    expect(html).not.toContain('hello&nbsp;world');
    expect(html).toMatch(/^<!doctype html>\s*<html>\s*<head>\s*<meta charset="utf-8">/);
    expect(html).toContain('中文正文显示正常。');
    if (mode === 'draft') expect(html).toContain('title="a > b"');
    const [[clipboardHtml]] = vi.mocked(copyRichTextToClipboard).mock.calls;
    expect(html).toContain(`<body>\n${clipboardHtml}\n</body>`);
    expect(clipboardHtml).not.toContain('<meta charset=');
  });

  it('extracts code-block link labels before protecting boundary whitespace', async () => {
    const output = path.join(tmpDir, 'links.html');
    fs.writeFileSync(path.join(tmpDir, 'draft.json'), JSON.stringify({
      articles: [{ article_type: 'newspic', title: 'Links', content: '<pre><a href="https://example.com"> link </a></pre>' }],
    }));

    await exportCommand(tmpDir, { output, clip: true, strict: true });

    const html = fs.readFileSync(output, 'utf8');
    expect(html).toContain('link: <span');
    expect(html).not.toContain('&amp;nbsp;');
    const [[clipboardHtml]] = vi.mocked(copyRichTextToClipboard).mock.calls;
    expect(html).toContain(`<body>\n${clipboardHtml}\n</body>`);
    expect(clipboardHtml).not.toContain('<meta charset=');
  });

  it.each(['[TODO: missing]', '[TBD]'])('rejects a source %s link before file or clipboard output', async placeholder => {
    const source = path.join(tmpDir, 'post.md');
    fs.writeFileSync(source, `${placeholder}(https://example.com)`);
    const output = path.join(tmpDir, 'rejected.html');

    await expect(exportCommand(source, { output, clip: true, strict: true })).rejects.toThrow(/Preflight checks failed/);

    expect(fs.existsSync(output)).toBe(false);
    expect(copyRichTextToClipboard).not.toHaveBeenCalled();
  });

  it.each(['\\[TODO\\]', '&#91;TODO&#93;', '&#x5b;TODO&#x5d;'])('rejects visible rendered placeholder %s', async placeholder => {
    const source = path.join(tmpDir, 'post.md');
    fs.writeFileSync(source, placeholder);
    const output = path.join(tmpDir, 'rejected.html');

    await expect(exportCommand(source, { output, clip: true, strict: true })).rejects.toThrow(/Preflight checks failed/);

    expect(fs.existsSync(output)).toBe(false);
    expect(copyRichTextToClipboard).not.toHaveBeenCalled();
  });

  it('allows resolved local reference images and placeholder links inside code examples', async () => {
    const image = path.join(tmpDir, 'image.png');
    await sharp({ create: { width: 2, height: 2, channels: 3, background: 'white' } }).png().toFile(image);
    const source = path.join(tmpDir, 'post.md');
    fs.writeFileSync(source, '![Diagram][figure]\n\n[figure]: local://image.png\n\n```md\n[TODO: example](https://example.com)\n[TBD](https://example.com)\n```\n\n`[TODO: inline](https://example.com)`');
    const output = path.join(tmpDir, 'examples.html');

    await exportCommand(source, { output, strict: true });

    expect(fs.readFileSync(output, 'utf8')).toContain('data:image/png;base64,');
  });

  it.each(['image.png', 'local://image.png'])('only inlines real img attributes while preserving %s examples', async resource => {
    await sharp({ create: { width: 2, height: 2, channels: 3, background: 'white' } }).png().toFile(path.join(tmpDir, 'image.png'));
    const source = path.join(tmpDir, 'post.md');
    fs.writeFileSync(source, `The filename is image.png.\n\n![Figure][figure]\n\n[figure]: ${resource}\n\n\`${resource}\`\n\n\`\`\`text\n![Example](${resource})\n\`\`\``);
    const output = path.join(tmpDir, 'preserved.html');

    await exportCommand(source, { output, strict: true });

    const html = fs.readFileSync(output, 'utf8');
    expect(html.match(/data:image\/png;base64,/g)).toHaveLength(1);
    expect(html).toContain('The filename is image.png.');
    expect(html).toContain(`>${resource}</code>`);
    expect(html).toContain(`![Example](${resource})`);
  });

  it.each(['javascript:alert', 'file:///outside.png', 'custom://image.png'])('rejects unsupported %s image schemes before sanitizer removes them', async resource => {
    const source = path.join(tmpDir, 'post.md');
    fs.writeFileSync(source, `![Figure][figure]\n\n[figure]: ${resource}`);
    const output = path.join(tmpDir, 'unsupported.html');

    await expect(exportCommand(source, { output })).rejects.toThrow(/Unsupported local image URI/);

    expect(fs.existsSync(output)).toBe(false);
  });

  it('inlines reference images and sends identical final HTML to file and clipboard', async () => {
    const image = path.join(tmpDir, 'diagram.png');
    await sharp({ create: { width: 2, height: 2, channels: 3, background: 'white' } }).png().toFile(image);
    const source = path.join(tmpDir, 'post.md');
    fs.writeFileSync(source, '![Diagram][figure]\n\n[figure]: diagram.png "Figure"\n\n[Source](https://example.com)');
    const output = path.join(tmpDir, 'out.html');

    await exportCommand(source, { output, clip: true, strict: true });

    const html = fs.readFileSync(output, 'utf8');
    expect(html).toContain(`data:image/png;base64,${fs.readFileSync(image).toString('base64')}`);
    expect(html).not.toContain('src="diagram.png"');
    expect(html).toContain('参考链接');
    const [[clipboardHtml]] = vi.mocked(copyRichTextToClipboard).mock.calls;
    expect(html).toContain(`<body>\n${clipboardHtml}\n</body>`);
    expect(clipboardHtml).not.toContain('<meta charset=');
  });

  it('inlines SDK-encoded local image paths with spaces', async () => {
    const image = path.join(tmpDir, 'diagram one.png');
    await sharp({ create: { width: 2, height: 2, channels: 3, background: 'white' } }).png().toFile(image);
    const source = path.join(tmpDir, 'post.md');
    fs.writeFileSync(source, '![Diagram](<diagram one.png>)');
    const output = path.join(tmpDir, 'spaces.html');

    await exportCommand(source, { output });

    expect(fs.readFileSync(output, 'utf8')).toContain('data:image/png;base64,');
  });

  it('inlines a reference image with a literal percent in its filename', async () => {
    const image = path.join(tmpDir, '100%diagram.png');
    await sharp({ create: { width: 2, height: 2, channels: 3, background: 'white' } }).png().toFile(image);
    const source = path.join(tmpDir, 'post.md');
    fs.writeFileSync(source, '![Diagram][figure]\n\n[figure]: 100%diagram.png');
    const output = path.join(tmpDir, 'percent.html');

    await exportCommand(source, { output });

    expect(fs.readFileSync(output, 'utf8')).toContain(`data:image/png;base64,${fs.readFileSync(image).toString('base64')}`);
  });

  it('rejects URI-encoded traversal in a reference image before output', async () => {
    const draft = path.join(tmpDir, 'draft');
    fs.mkdirSync(draft);
    await sharp({ create: { width: 2, height: 2, channels: 3, background: 'white' } }).png().toFile(path.join(tmpDir, 'outside.png'));
    const source = path.join(draft, 'post.md');
    fs.writeFileSync(source, '![Diagram][figure]\n\n[figure]: %2e%2e%2foutside.png');
    const output = path.join(tmpDir, 'rejected.html');

    await expect(exportCommand(source, { output })).rejects.toThrow(/escapes directory/);

    expect(fs.existsSync(output)).toBe(false);
  });

  it('uses project roots for Jekyll paths and leaves reference image code examples unchanged', async () => {
    vi.spyOn(process, 'cwd').mockReturnValue(tmpDir);
    const posts = path.join(tmpDir, '_posts');
    fs.mkdirSync(posts);
    await sharp({ create: { width: 2, height: 2, channels: 3, background: 'white' } }).png().toFile(path.join(tmpDir, 'a&b.png'));
    const source = path.join(posts, 'post.md');
    fs.writeFileSync(source, '![Root][figure]\n\n[figure]: /a&b.png\n\n```md\n![Example][secret]\n\n[secret]: ../missing.png\n```');
    const output = path.join(tmpDir, 'root.html');

    await exportCommand(source, { output, strict: true });

    const html = fs.readFileSync(output, 'utf8');
    expect(html).toContain('data:image/png;base64,');
    expect(html).toContain('../missing.png');
    expect(html).toContain('Example');
  });

  it.each(['traversal', 'symlink', 'corrupt', 'local-traversal', 'local-symlink', 'local-corrupt'])('rejects a %s reference image before output', async kind => {
    const failure = kind.replace('local-', '');
    const draft = path.join(tmpDir, 'draft');
    fs.mkdirSync(draft);
    const outside = path.join(tmpDir, 'outside.png');
    await sharp({ create: { width: 2, height: 2, channels: 3, background: 'white' } }).png().toFile(outside);
    let destination = '../outside.png';
    if (failure === 'symlink') {
      destination = 'image.png';
      fs.symlinkSync(outside, path.join(draft, destination));
    } else if (failure === 'corrupt') {
      destination = 'image.png';
      fs.writeFileSync(path.join(draft, destination), 'not an image');
    }
    const source = path.join(draft, 'post.md');
    fs.writeFileSync(source, `![Diagram][figure]\n\n[figure]: ${kind.startsWith('local-') ? 'local://' : ''}${destination}`);
    const output = path.join(tmpDir, 'rejected.html');
    vi.mocked(copyRichTextToClipboard).mockClear();

    await expect(exportCommand(source, { output, clip: true })).rejects.toThrow(
      failure === 'traversal' ? /escapes directory/ : failure === 'symlink' ? /outside directory/ : /unsupported image format/i
    );
    expect(fs.existsSync(output)).toBe(false);
    expect(copyRichTextToClipboard).not.toHaveBeenCalled();
  });

  it('exports single markdown post to output HTML with inlined styles and Jekyll attribute normalization', async () => {
    const mdFile = path.join(tmpDir, 'test.md');
    fs.writeFileSync(
      mdFile,
      `---
title: Test Post
---
# Hello World

Here is an [External Link](https://example.com/demo){:target="_blank"}.

\`\`\`swift
// [TODO: inside code block should not trigger preflight error]
let url = "local://inside-code.png"
\`\`\`
`
    );

    const outFile = path.join(tmpDir, 'output.html');
    await exportCommand(mdFile, { output: outFile, strict: true });

    expect(fs.existsSync(outFile)).toBe(true);
    const html = fs.readFileSync(outFile, 'utf8');
    expect(html).toContain('External Link');
    expect(html).toContain('参考链接');
    expect(html).toContain('https://example.com/demo');
    expect(html).not.toContain('{:target="_blank"}');
    expect(html).not.toContain('<a href="https://example.com/demo"');
  });

  it('exports draft.json directory without double-rendering HTML and blocks path traversal', async () => {
    const draftDir = path.join(tmpDir, 'my-draft');
    fs.mkdirSync(draftDir);

    const coverPath = path.join(draftDir, 'cover.png');
    await sharp({
      create: { width: 940, height: 400, channels: 3, background: { r: 255, g: 255, b: 255 } },
    })
      .png()
      .toFile(coverPath);

    const bodyImgPath = path.join(draftDir, 'diagram.png');
    await sharp({ create: { width: 2, height: 2, channels: 3, background: 'white' } }).png().toFile(bodyImgPath);

    const preRenderedHtml = '<section class="custom-wrapper"><p>Press the ` key</p><p>Pre-rendered <a href="https://example.com/ref">Reference</a> and <img src="local://diagram.png"></p><p>then ` again</p></section>';
    fs.writeFileSync(
      path.join(draftDir, 'draft.json'),
      JSON.stringify({
        articles: [
          {
            article_type: 'news',
            title: 'Dir Draft',
            thumb_media_id: 'local://cover.png',
            content: preRenderedHtml,
          },
        ],
      })
    );

    const outFile = path.join(tmpDir, 'dir-out.html');
    await exportCommand(draftDir, { output: outFile, strict: true });

    const html = fs.readFileSync(outFile, 'utf8');
    expect(html).toContain('<section class="custom-wrapper">');
    expect(html).toContain('data:image/png;base64,');
    expect(html).not.toContain('local://diagram.png');
    expect(html).toContain('https://example.com/ref');
  });

  it('rejects path traversal in draft.json local:// placeholder during export', async () => {
    const draftDir = path.join(tmpDir, 'bad-draft');
    fs.mkdirSync(draftDir);
    fs.writeFileSync(
      path.join(draftDir, 'draft.json'),
      JSON.stringify({
        articles: [
          {
            article_type: 'news',
            title: 'Bad Draft',
            thumb_media_id: 'local://../../etc/passwd',
            content: '<p>Hello</p>',
          },
        ],
      })
    );

    await expect(exportCommand(draftDir, { strict: true })).rejects.toThrow(
      /Local placeholder path escapes directory/
    );
  });

  it('rejects external symlink target in draft.json local:// placeholder (canonical containment)', async () => {
    const draftDir = path.join(tmpDir, 'symlink-draft');
    fs.mkdirSync(draftDir);

    const outsideFile = path.join(tmpDir, 'outside-secret.png');
    fs.writeFileSync(outsideFile, 'secret');

    const symlinkPath = path.join(draftDir, 'symlink.png');
    fs.symlinkSync(outsideFile, symlinkPath);

    fs.writeFileSync(
      path.join(draftDir, 'draft.json'),
      JSON.stringify({
        articles: [
          {
            article_type: 'news',
            title: 'Symlink Draft',
            thumb_media_id: 'local://symlink.png',
            content: '<p>Hello</p>',
          },
        ],
      })
    );

    await expect(exportCommand(draftDir, { strict: true })).rejects.toThrow(
      /Local placeholder targets file outside directory/
    );
  });

  it('throws an error when local body image has unsupported format', async () => {
    const draftDir = path.join(tmpDir, 'bad-format-draft');
    fs.mkdirSync(draftDir);

    fs.writeFileSync(path.join(draftDir, 'image.xyz'), 'xyz-data');
    fs.writeFileSync(
      path.join(draftDir, 'draft.json'),
      JSON.stringify({
        articles: [
          {
            article_type: 'news',
            title: 'Bad Format Draft',
            thumb_media_id: 'local://image.xyz',
            content: '<p><img src="local://image.xyz"></p>',
          },
        ],
      })
    );

    await expect(exportCommand(draftDir, { strict: false })).rejects.toThrow(
      /Unsupported image format "\.xyz"/
    );
  });

  it('throws when strict mode encounters unresolved TODO placeholders in prose', async () => {
    const mdFile = path.join(tmpDir, 'todo.md');
    fs.writeFileSync(
      mdFile,
      `---
title: Todo Post
---
# Draft Article
[TODO: Need more content here]
`
    );

    const outFile = path.join(tmpDir, 'todo-out.html');
    await expect(exportCommand(mdFile, { output: outFile, strict: true })).rejects.toThrow(
      /Preflight checks failed/
    );

    expect(fs.existsSync(outFile)).toBe(false);
  });

  it('embeds rendered display math formulas via a private per-run temp directory and cleans it up', async () => {
    const cwdDir = path.join(tmpDir, 'workspace');
    fs.mkdirSync(cwdDir);
    vi.spyOn(process, 'cwd').mockReturnValue(cwdDir);

    const createdDirs: string[] = [];
    const realMkdtempSync = fs.mkdtempSync.bind(fs);
    vi.spyOn(fs, 'mkdtempSync').mockImplementation((prefix, options) => {
      const dir = realMkdtempSync(prefix, options);
      if (String(prefix).includes('wechat-publisher-export-')) createdDirs.push(dir);
      return dir;
    });
    let observedMode: number | undefined;
    const realChmodSync = fs.chmodSync.bind(fs);
    vi.spyOn(fs, 'chmodSync').mockImplementation((target, mode) => {
      realChmodSync(target, mode);
      if (String(target).includes('wechat-publisher-export-')) {
        observedMode = fs.statSync(target).mode & 0o777;
      }
    });

    const source = path.join(cwdDir, 'math.md');
    fs.writeFileSync(source, 'Formula test:\n\n$$\nE = mc^2\n$$\n');
    const output = path.join(cwdDir, 'math.html');

    await exportCommand(source, { output, strict: true });

    expect(createdDirs).toHaveLength(1);
    expect(createdDirs[0]).toContain('wechat-publisher-export-');
    if (process.platform !== 'win32') {
      expect(observedMode).toBe(0o700);
    }
    expect(fs.existsSync(createdDirs[0])).toBe(false);

    const html = fs.readFileSync(output, 'utf8');
    expect(html).toContain('<meta charset="utf-8">');
    expect(html).toContain('data:image/png;base64,');
    expect(html).not.toMatch(/src="\/(?:var|tmp)\//);
    expect(fs.existsSync(path.join(cwdDir, 'wechat-publisher'))).toBe(false);
  });

  it('embeds rendered Mermaid diagrams via a private per-run temp directory and cleans it up', async () => {
    const cwdDir = path.join(tmpDir, 'workspace');
    fs.mkdirSync(cwdDir);
    vi.spyOn(process, 'cwd').mockReturnValue(cwdDir);

    const createdDirs: string[] = [];
    const realMkdtempSync = fs.mkdtempSync.bind(fs);
    vi.spyOn(fs, 'mkdtempSync').mockImplementation((prefix, options) => {
      const dir = realMkdtempSync(prefix, options);
      if (String(prefix).includes('wechat-publisher-export-')) createdDirs.push(dir);
      return dir;
    });

    const renderedPng = path.join(tmpDir, 'rendered-mermaid.png');
    await sharp({ create: { width: 2, height: 2, channels: 3, background: 'white' } })
      .png()
      .toFile(renderedPng);
    let modeDuringRender: number | undefined;
    const spy = vi.spyOn(SdkMermaidRenderer.prototype, 'renderToImage').mockImplementation(async function (this: SdkMermaidRenderer) {
      if (process.platform !== 'win32' && createdDirs[0]) {
        modeDuringRender = fs.statSync(createdDirs[0]).mode & 0o777;
      }
      return renderedPng;
    });

    const uniqueNode = `Node_${randomUUID().replace(/-/g, '')}`;
    const source = path.join(cwdDir, 'mermaid.md');
    fs.writeFileSync(source, `Diagram:\n\n\`\`\`mermaid\nflowchart LR\n  ${uniqueNode} --> Done\n\`\`\`\n`);
    const output = path.join(cwdDir, 'mermaid.html');

    await exportCommand(source, { output, strict: true });

    expect(spy).toHaveBeenCalledTimes(1);
    expect(createdDirs).toHaveLength(1);
    if (process.platform !== 'win32') {
      expect(modeDuringRender).toBe(0o700);
    }
    expect(fs.existsSync(createdDirs[0])).toBe(false);

    const html = fs.readFileSync(output, 'utf8');
    expect(html).toContain('data:image/png;base64,');
    expect(html).toContain('alt="mermaid-diagram"');
    expect(html).not.toContain(renderedPng);
    expect(html).not.toMatch(/src="\/(?:var|tmp)\//);
    expect(fs.existsSync(path.join(cwdDir, 'wechat-publisher'))).toBe(false);
  });

  it('cleans up the per-run temp directory when rendering fails and skips creation for plain markdown', async () => {
    const cwdDir = path.join(tmpDir, 'workspace');
    fs.mkdirSync(cwdDir);
    vi.spyOn(process, 'cwd').mockReturnValue(cwdDir);

    const createdDirs: string[] = [];
    const realMkdtempSync = fs.mkdtempSync.bind(fs);
    vi.spyOn(fs, 'mkdtempSync').mockImplementation((prefix, options) => {
      const dir = realMkdtempSync(prefix, options);
      if (String(prefix).includes('wechat-publisher-export-')) createdDirs.push(dir);
      return dir;
    });

    const plainSource = path.join(cwdDir, 'plain.md');
    fs.writeFileSync(plainSource, '# Plain Heading\n\nNo diagrams or formulas here.\n');
    await exportCommand(plainSource, { output: path.join(cwdDir, 'plain.html'), strict: true });
    expect(createdDirs).toHaveLength(0);

    const failingSource = path.join(cwdDir, 'failing.md');
    fs.writeFileSync(failingSource, '![Broken](javascript:alert(1))\n\n$$\nE = mc^2\n$$\n');
    await expect(exportCommand(failingSource, { output: path.join(cwdDir, 'failing.html') })).rejects.toThrow(/Unsupported local image URI/);
    expect(createdDirs).toHaveLength(1);
    expect(fs.existsSync(createdDirs[0])).toBe(false);
  });

  it('continues to reject user-authored absolute filesystem image paths outside cwd', async () => {
    const cwdDir = path.join(tmpDir, 'workspace');
    fs.mkdirSync(cwdDir);
    vi.spyOn(process, 'cwd').mockReturnValue(cwdDir);

    const outsidePng = path.join(tmpDir, 'outside.png');
    await sharp({ create: { width: 2, height: 2, channels: 3, background: 'white' } })
      .png()
      .toFile(outsidePng);

    const source = path.join(cwdDir, 'leak.md');
    fs.writeFileSync(source, `![Leaked](${outsidePng})\n`);
    const output = path.join(cwdDir, 'leak.html');

    await expect(exportCommand(source, { output })).rejects.toThrow();
    expect(fs.existsSync(output)).toBe(false);
  });

  it('fails in --strict mode when MERMAID_RENDER_FAILED occurs while preserving non-strict warnings', async () => {
    const cwdDir = path.join(tmpDir, 'workspace');
    fs.mkdirSync(cwdDir);
    vi.spyOn(process, 'cwd').mockReturnValue(cwdDir);

    vi.spyOn(MermaidRenderer.prototype, 'renderToImage').mockRejectedValue(
      new Error('Kroki unavailable'),
    );

    const source = path.join(cwdDir, 'mermaid-fail.md');
    fs.writeFileSync(source, 'Diagram:\n\n```mermaid\nflowchart LR\n  A --> B\n```\n');

    const warnOutput = path.join(cwdDir, 'warn.html');
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    await exportCommand(source, { output: warnOutput });
    expect(fs.existsSync(warnOutput)).toBe(true);
    expect(logSpy.mock.calls.some(args => String(args[0]).includes('MERMAID_RENDER_FAILED'))).toBe(true);

    const strictOutput = path.join(cwdDir, 'strict.html');
    await expect(exportCommand(source, { output: strictOutput, strict: true })).rejects.toThrow(
      /MERMAID_RENDER_FAILED/,
    );
    expect(fs.existsSync(strictOutput)).toBe(false);

    const receipt = await exportResult(source, { output: strictOutput, strict: true });
    expect(receipt.status).toBe('failed');
    expect(receipt.artifact).toBeNull();
    expect(receipt.diagnostics.some(d => d.code === 'RENDER_ERROR')).toBe(true);
  });

  it('fails in --strict mode when FORMULA_RENDER_FAILED occurs while preserving non-strict warnings', async () => {
    const cwdDir = path.join(tmpDir, 'workspace');
    fs.mkdirSync(cwdDir);
    vi.spyOn(process, 'cwd').mockReturnValue(cwdDir);

    vi.spyOn(SdkFormulaRenderer.prototype, 'renderToImage').mockRejectedValue(
      new Error('Formula render failed'),
    );

    const source = path.join(cwdDir, 'formula-fail.md');
    fs.writeFileSync(source, 'Formula:\n\n$$\nE = mc^2\n$$\n');

    const warnOutput = path.join(cwdDir, 'warn.html');
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    await exportCommand(source, { output: warnOutput });
    expect(fs.existsSync(warnOutput)).toBe(true);
    expect(logSpy.mock.calls.some(args => String(args[0]).includes('FORMULA_RENDER_FAILED'))).toBe(true);

    const strictOutput = path.join(cwdDir, 'strict.html');
    await expect(exportCommand(source, { output: strictOutput, strict: true })).rejects.toThrow(
      /FORMULA_RENDER_FAILED/,
    );
    expect(fs.existsSync(strictOutput)).toBe(false);
  });
});

it('inlines relative Markdown images and rejects corrupt images before writing', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'portable-export-'));
  try {
    await sharp({ create: { width: 2, height: 2, channels: 3, background: 'white' } }).png().toFile(path.join(dir, 'image.png'));
    fs.writeFileSync(path.join(dir, 'post.md'), '![real](image.png)');
    await exportCommand(path.join(dir, 'post.md'), { output: path.join(dir, 'out.html') });
    expect(fs.readFileSync(path.join(dir, 'out.html'), 'utf8')).toContain('data:image/png;base64,');
    fs.writeFileSync(path.join(dir, 'image.png'), 'fake png');
    await expect(exportCommand(path.join(dir, 'post.md'), { output: path.join(dir, 'bad.html') })).rejects.toThrow();
    expect(fs.existsSync(path.join(dir, 'bad.html'))).toBe(false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

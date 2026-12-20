import fs from 'fs';
import os from 'os';
import path from 'path';
import { createHash, randomUUID } from 'crypto';
import { maskProtectedRegions, replaceSourceRegions } from '../lib/source-regions';
import { normalizeJekyllMarkdown, parseMarkdown, parseMarkdownSource, extractImagePaths, replaceImagePaths } from '../lib/parser';
import { readPortableImage, resolveContainedFile } from '../lib/media';
import { MermaidRenderer } from '../lib/mermaid-renderer';
import { FormulaRenderer } from '../lib/formula-renderer';
import { standalonePreviewHtml } from '../lib/preview-html';
import { renderMarkdownToWechat } from '@rbbtsn0w/wechat-markdown';
import { LEGACY_THEME_NAME } from '../lib/theme-registry';
import { decodeHtmlEntities, normalizeLinksAndFootnotes, preserveCodeBlockSpaces } from '../lib/converter';
import { copyRichTextToClipboard } from '../lib/clipboard';
import { PreflightIssue, runPreflightCheck } from '../lib/preflight';
import {
  parseLocalPlaceholder,
  readDraftPayloadFromDirectory,
  resolveLocalFile,
} from '../lib/directory-draft';

export interface ExportCommandOptions {
  clip?: boolean;
  output?: string;
  theme?: string;
  strict?: boolean;
  footnotes?: boolean;
}

type ExportErrorCode = 'INPUT_ERROR' | 'RENDER_ERROR' | 'MEDIA_ERROR' | 'PREFLIGHT_FAILED' | 'OUTPUT_ERROR';

class ExportInputError extends Error {}

interface ExportReport {
  sha256: string | null;
  artifact: { path: string; sha256: string } | null;
  issues: PreflightIssue[];
  clipboard?: { status: 'unattempted' | 'confirmed' | 'failed'; platform: string };
  outputFailed?: boolean;
  errorCode: ExportErrorCode;
}

const exportErrorMessages: Record<ExportErrorCode, string> = {
  INPUT_ERROR: 'Check the Markdown file and the requested destination.',
  RENDER_ERROR: 'Check the Markdown content and rendering options.',
  MEDIA_ERROR: 'Check the referenced local media paths and image types.',
  PREFLIGHT_FAILED: 'Resolve the preflight findings and try again.',
  OUTPUT_ERROR: 'Check that the output path is writable and distinct from the source.',
};

export function exportCommand(targetPath: string, options: ExportCommandOptions = {}): Promise<void> {
  return runExport(targetPath, options);
}

export async function exportResult(targetPath: string, options: ExportCommandOptions) {
  const sourcePath = path.resolve(targetPath);
  const report: ExportReport = { sha256: null, artifact: null, issues: [], errorCode: 'INPUT_ERROR' };
  if (options.clip) report.clipboard = { status: 'unattempted', platform: process.platform };
  let failure: { code: ExportErrorCode; message: string } | undefined;
  try {
    if (!options.output && !options.clip) throw new ExportInputError('JSON export requires --output or --clip.');
    await runExport(sourcePath, options, report);
  } catch (error) {
    failure = {
      code: report.errorCode,
      message: error instanceof ExportInputError ? error.message : exportErrorMessages[report.errorCode],
    };
    console.error(error instanceof Error ? error.message : String(error));
    if (error instanceof ExportInputError && error.cause instanceof Error) console.error(error.cause.message);
  }

  const diagnostics = report.issues.map(issue => ({ ...issue, code: 'PREFLIGHT' }));
  if (failure) {
    diagnostics.push({ severity: 'error', ...failure });
  }
  if (report.clipboard) {
    if (report.outputFailed) diagnostics.push({ severity: 'error', code: 'OUTPUT_ERROR', message: exportErrorMessages.OUTPUT_ERROR });
    if (report.clipboard.status === 'failed') diagnostics.push({
      severity: 'error', code: 'CLIPBOARD_ERROR', message: 'Rich-text copy failed. Export an HTML file or check clipboard support.',
    });
    const copied = report.clipboard.status === 'confirmed';
    const partial = (copied && report.outputFailed) || (!copied && report.artifact !== null);
    let nextAction = 'correct_input_or_output';
    if (copied) nextAction = 'paste_into_editor';
    else if (report.artifact) nextAction = 'open_preview';
    else if (report.clipboard.status === 'failed' && !report.outputFailed) nextAction = 'export_to_file';
    return {
      schemaVersion: 2, status: partial ? 'partial' : copied ? 'copied' : 'failed',
      source: { path: sourcePath, sha256: report.sha256 }, artifact: report.artifact,
      clipboard: report.clipboard, diagnostics, nextAction,
    };
  }
  return {
    schemaVersion: 1,
    status: failure ? 'failed' : 'exported',
    source: { path: sourcePath, sha256: report.sha256 },
    artifact: report.artifact,
    diagnostics,
    nextAction: failure ? 'correct_input_or_output' : 'open_preview',
  };
}

async function runExport(targetPath: string, options: ExportCommandOptions, report?: ExportReport): Promise<void> {
  const log = report ? console.error : console.log;
  const fullPath = path.resolve(process.cwd(), targetPath);
  if (!fs.existsSync(fullPath)) {
    if (report) throw new ExportInputError('The Markdown source file does not exist.');
    throw new Error(`File or directory not found: ${fullPath}`);
  }

  let isPreRenderedHtml = false;
  let sourceContent = '';
  let sourcePath = fullPath;
  let coverPath: string | undefined;
  let mediaBaseDir = path.dirname(fullPath);

  const stat = fs.statSync(fullPath);
  if (report && !stat.isFile()) throw new ExportInputError('JSON export requires a single Markdown file.');
  if (stat.isDirectory()) {
    mediaBaseDir = fullPath;
    // Draft directory mode: check if a single JSON draft payload exists
    const jsonFiles = fs
      .readdirSync(fullPath)
      .filter(file => file.toLowerCase().endsWith('.json'));

    if (jsonFiles.length === 1) {
      const draftData = readDraftPayloadFromDirectory(fullPath);
      if (draftData.articles.length !== 1) throw new Error('Export supports one article per draft directory.');
      sourcePath = path.join(fullPath, jsonFiles[0]);
      const firstArticle = draftData.articles[0] || {};
      sourceContent = typeof firstArticle.content === 'string' ? firstArticle.content : '';
      isPreRenderedHtml = true;

      const rawThumb = typeof firstArticle.thumb_media_id === 'string' ? firstArticle.thumb_media_id : '';
      if (parseLocalPlaceholder(rawThumb)) {
        coverPath = resolveLocalFile(fullPath, rawThumb);
      }

    } else {
      const mdCandidates = ['index.md', 'README.md', 'post.md'];
      const found = mdCandidates.find(f => fs.existsSync(path.join(fullPath, f)));
      if (!found) {
        throw new Error(`No draft JSON or markdown file found in directory: ${fullPath}`);
      }
      sourcePath = path.join(fullPath, found);
      const parsed = parseMarkdown(sourcePath);
      sourceContent = parsed.contentMarkdown || '';
      if (parsed.localThumbPath) {
        const candidateCover = path.resolve(fullPath, parsed.localThumbPath);
        if (fs.existsSync(candidateCover) || options.strict) {
          coverPath = candidateCover;
        }
      }
    }
  } else {
    // Single markdown file mode
    const bytes = report ? fs.readFileSync(fullPath) : undefined;
    if (bytes && report) report.sha256 = createHash('sha256').update(bytes).digest('hex');
    let parsed: ReturnType<typeof parseMarkdown>;
    try {
      parsed = bytes ? parseMarkdownSource(bytes.toString('utf8'), fullPath) : parseMarkdown(fullPath);
    } catch (error) {
      if (report) {
        throw new ExportInputError('Check the Markdown front matter and supported article type.', { cause: error });
      }
      throw error;
    }
    sourceContent = parsed.contentMarkdown || '';
    if (parsed.localThumbPath) {
      const rawThumb = parsed.localThumbPath;
      const candidateFromCwd = path.resolve(process.cwd(), rawThumb.replace(/^\//, ''));
      const candidateFromFileDir = path.resolve(path.dirname(fullPath), rawThumb);
      if (fs.existsSync(candidateFromCwd)) {
        coverPath = candidateFromCwd;
      } else if (fs.existsSync(candidateFromFileDir)) {
        coverPath = candidateFromFileDir;
      } else if (options.strict) {
        coverPath = candidateFromCwd;
      }
    }
  }

  if (!sourceContent.trim()) {
    if (report) throw new ExportInputError('The Markdown source has no content to export.');
    throw new Error(`No content found to export from ${targetPath}`);
  }

  const inlineImage = async (encodedResource: string): Promise<string> => {
    const resource = decodeHtmlEntities(encodedResource);
    if (/^(?:https?:|data:|\/\/)/i.test(resource)) return encodedResource;
    if (/^[a-z][a-z0-9+.-]*:/i.test(resource) && !resource.startsWith('local://')) {
      throw new Error(`Unsupported local image URI: ${resource}`);
    }
    const local = parseLocalPlaceholder(resource);
    const base = !local && resource.startsWith('/') ? process.cwd() : mediaBaseDir;
    const relative = local ? resource.slice('local://'.length) : resource.replace(/^\//, '');
    let localPath = relative;
    {
      try {
        const decoded = decodeURIComponent(relative);
        localPath = fs.existsSync(path.resolve(base, decoded)) ? decoded : relative;
      } catch (error) {
        // The SDK preserves literal percent signs in otherwise valid filenames.
        if (!(error instanceof URIError)) throw error;
      }
    }
    const file = resolveContainedFile(base, localPath);
    return readPortableImage(file);
  };

  // 1. Render Markdown to Inlined WeChat HTML (skip if already HTML from draft.json)
  if (report) report.errorCode = 'RENDER_ERROR';
  let baseHtml = sourceContent;
  if (!isPreRenderedHtml) {
    const normalizedMd = normalizeJekyllMarkdown(sourceContent);
    // Preserve local resources through SDK URL sanitization without rewriting code examples.
    const localSchemeMarker = `https://wechat-export-${randomUUID()}.invalid/`;
    const visible = maskProtectedRegions(normalizedMd);
    const renderSource = replaceSourceRegions(normalizedMd, [...visible.matchAll(/local:\/\//g)].map(match => ({
      start: match.index!,
      end: match.index! + match[0].length,
      replacement: localSchemeMarker,
    })));
    const themeName = options.theme || LEGACY_THEME_NAME;
    let imageError: unknown;
    let renderTempDir: string | undefined;
    const ensureRenderTempDir = (): string => {
      if (!renderTempDir) {
        renderTempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wechat-publisher-export-'));
        if (process.platform !== 'win32') {
          fs.chmodSync(renderTempDir, 0o700);
        }
      }
      return renderTempDir;
    };
    let mermaidRenderer: MermaidRenderer | undefined;
    let formulaRenderer: FormulaRenderer | undefined;
    try {
      const sdkResult = await renderMarkdownToWechat(renderSource, {
        theme: themeName,
        macCodeBlock: true,
        footnoteLinks: false,
        services: {
          mermaidRenderer: {
            renderToImage: async code => {
              mermaidRenderer ??= new MermaidRenderer(path.join(ensureRenderTempDir(), 'mermaid'));
              return readPortableImage(await mermaidRenderer.renderToImage(code));
            },
          },
          formulaRenderer: {
            renderToImage: async (expression, display) => {
              formulaRenderer ??= new FormulaRenderer(path.join(ensureRenderTempDir(), 'formulas'));
              return readPortableImage(await formulaRenderer.renderToImage(expression, display));
            },
          },
        },
        resolveImage: resource => {
          const original = decodeHtmlEntities(resource).replace(localSchemeMarker, 'local://');
          if (/^[a-z][a-z0-9+.-]*:/i.test(original)
            && !/^(?:https?:|data:)/i.test(original) && !original.startsWith('local://')) {
            imageError = new Error(`Unsupported local image URI: ${original}`);
          }
          // SDK substitutions replace arbitrary prose too; only our final img-attribute pass may inline.
          return resource;
        },
      });
      if (imageError) {
        if (report) report.errorCode = 'MEDIA_ERROR';
        throw imageError;
      }
      const renderFailures: Array<{ code: string; message: string }> = [];
      for (const diagnostic of sdkResult.diagnostics) {
        if (diagnostic.code === 'MERMAID_RENDER_FAILED' || diagnostic.code === 'FORMULA_RENDER_FAILED') {
          log(`⚠️  [${diagnostic.code}] ${diagnostic.message}`);
          renderFailures.push(diagnostic);
        }
      }
      if (options.strict && renderFailures.length > 0) {
        const codes = [...new Set(renderFailures.map(item => item.code))].join(', ');
        throw new Error(`Strict export failed due to render errors: ${codes}`);
      }
      baseHtml = sdkResult.html.split(localSchemeMarker).join('local://');
    } finally {
      if (renderTempDir) {
        fs.rmSync(renderTempDir, { recursive: true, force: true });
      }
    }
  }

  if (report) report.errorCode = 'MEDIA_ERROR';
  const replacements: Record<string, string> = {};
  const scanOptions = { markdownInline: false };
  for (const resource of extractImagePaths(baseHtml, scanOptions)) {
    replacements[resource] = await inlineImage(resource);
  }
  baseHtml = replaceImagePaths(baseHtml, replacements, scanOptions);

  if (report) report.errorCode = 'PREFLIGHT_FAILED';
  // 2. Run Preflight Inspection
  // Validate cover dimensions only in strict mode, consistent with publish-dir
  log(`🔍 Running preflight checks on ${path.basename(targetPath)}...`);
  const preflight = await runPreflightCheck({
    content: baseHtml,
    sourceMarkdown: isPreRenderedHtml ? undefined : sourceContent,
    coverPath: options.strict ? coverPath : undefined,
    strict: options.strict,
    markdownInline: scanOptions.markdownInline,
  });

  if (report) report.issues = preflight.issues;
  if (preflight.issues.length > 0) {
    log('\n--- Preflight Findings ---');
    for (const issue of preflight.issues) {
      const tag = issue.severity === 'error' ? '❌ [ERROR]' : '⚠️  [WARN]';
      log(`${tag} ${issue.message}`);
    }
    log('--------------------------\n');
  }

  if (!preflight.passed) {
    throw new Error('Preflight checks failed with errors. Aborting export (use without --strict or resolve errors).');
  }

  if (report) report.errorCode = 'RENDER_ERROR';
  // 3. Process Links & Footnotes
  const useFootnotes = options.footnotes ?? true;
  const { html: linkedHtml, footnotes } = normalizeLinksAndFootnotes(baseHtml, {
    appendSection: useFootnotes,
  });
  const finalHtml = preserveCodeBlockSpaces(linkedHtml);

  // 4. Output / Clipboard
  if (options.output) {
    if (report) report.errorCode = 'OUTPUT_ERROR';
    try {
      const artifact = writePreview(options.output, sourcePath, finalHtml);
      if (report) report.artifact = artifact;
      log(`✅ Saved formatted HTML to: ${artifact.path}`);
    } catch (error) {
      if (!report?.clipboard) throw error;
      report.outputFailed = true;
      log(exportErrorMessages.OUTPUT_ERROR);
    }
  }

  if (options.clip) {
    log('📋 Copying rich-text HTML into system clipboard...');
    let clipResult;
    try {
      clipResult = await copyRichTextToClipboard(finalHtml);
    } catch (error) {
      if (!report?.clipboard) throw error;
      report.clipboard.status = 'failed';
      const cause = error instanceof Error ? error.message : String(error);
      log(`Failed to copy rich-text to clipboard: ${cause}`);
      return;
    }
    if (report?.clipboard) {
      report.clipboard = { status: clipResult.success ? 'confirmed' : 'failed', platform: clipResult.platform };
    }
    if (clipResult.success) {
      log('🎉 Success! Rich-text copied to clipboard. You can now paste (⌘+V) directly into WeChat Official Account editor.');
    } else {
      const message = `Failed to copy rich-text to clipboard: ${clipResult.error ?? 'Unknown clipboard error.'}`;
      if (!report) throw new Error(message);
      log(message);
    }
  }

  if (!options.clip && !options.output) {
    log(`\n✨ Rendered ${finalHtml.length} bytes of WeChat inline HTML with ${footnotes.length} footnotes.`);
    log('💡 Tip: pass --clip to copy directly to clipboard, or -o output.html to save.');
  }
}

function writePreview(destination: string, sourcePath: string, finalHtml: string) {
  const outPath = path.resolve(destination);
  if (fs.existsSync(outPath)) {
    const source = fs.statSync(sourcePath);
    const output = fs.statSync(outPath);
    if (source.dev === output.dev && source.ino === output.ino) throw new Error('Output must not overwrite the source file.');
  }
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  const previewHtml = standalonePreviewHtml(finalHtml);
  fs.writeFileSync(outPath, previewHtml, 'utf8');
  return { path: outPath, sha256: createHash('sha256').update(previewHtml, 'utf8').digest('hex') };
}

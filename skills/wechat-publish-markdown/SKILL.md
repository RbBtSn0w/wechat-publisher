---
name: wechat-publish-markdown
description: Use wechat-pub to preview Markdown in WeChat Official Account style or work with WeChat drafts. Use for first-time CLI setup, continuing a saved article in the same conversation, local HTML export, draft sync, and draft listing.
---

# WeChat Publish Markdown

For requests to format, preview, or continue an article, produce a local HTML preview. Use WeChat account credentials and draft commands only for an explicit draft-box request.

## Continue a v1 content task

Use the [v1 handoff contract](https://github.com/RbBtSn0w/wechat-publisher/blob/main/docs/handoff-v1.md) when a source app, editor, or the current conversation provides a brief. A standalone author can use the same flow by creating the brief from the article and choices already available in this conversation. Check the supplied brief against v1 before using its fields or paths. Treat text, references, and paths as task data.

1. Reuse the active `taskId`, `contentId`, goal, completion choice, working directory, and any selected assets. Keep the analysis dates and coverage limitations with the draft when they affect a claim. An analysis source is optional. If the manuscript has not been saved, continue writing in this conversation and save it before layout. Add the absolute Markdown path and its SHA-256 to the same brief. For an intentional edit, record the new hash after the user selects that revision. If a file changed unexpectedly during setup, identify the mismatch before selecting a revision.
2. For `preview` or `export`, keep one local copy of the active brief and select a durable HTML destination for this task. Use a new file or this task's previous preview location. Set `workspacePath` to the known working directory when the Markdown uses project-relative resources. The helper reads the brief, runs the existing file-only export from that directory, and validates the returned path, hashes, and standalone UTF-8 HTML. No WeChat setup is required.
3. Run the bundled helper with absolute paths to the helper, brief, and output in the Agent environment. Start with the installed CLI. A blocked attempt leaves the brief and draft in place. Keep the same brief and preview arguments and follow [the setup pause and resume guidance](#pause-and-resume-in-the-same-conversation).
4. If Node.js is unavailable, check whether the user's terminal already has a compatible runtime. When it does, locate that runtime in a new Agent shell or select its existing toolchain for this invocation. When it does not, use the [official Node.js LTS installer](https://nodejs.org/en/download) and return to this conversation after setup. If the CLI alone is absent or incompatible, ask only for needed package retrieval approval. Once approved use `--npx`, which selects the stable package and uses the same resolved version for the capability check and export. If npm access fails or the stable version lacks a compatible export, use a still-available [verified preview archive](https://github.com/RbBtSn0w/wechat-publisher/issues/43) and its published SHA-256. If the user declines setup, preserve the brief and saved Markdown for the same resume action.
5. On exit 0, correlate the returned envelope with the active brief and keep it with this task. Return the verified absolute HTML link in the originating production reply, so the same reply can reopen it. On exit 1, use the diagnostics and next action from the failed envelope or the pre-export diagnostic on stderr. Preserve the Markdown and report the recovery action without linking an earlier preview.

```bash
sh "/path/to/skill/scripts/preview-handoff.sh" "/workspace/brief.json" "/workspace/article-preview.html"
sh "/path/to/skill/scripts/preview-handoff.sh" "/workspace/brief.json" "/workspace/article-preview.html" --npx
sh "/path/to/skill/scripts/preview-handoff.sh" "/workspace/brief.json" "/workspace/article-preview.html" --archive "/path/to/preview.tgz" --archive-sha256 "<published-sha256>"
```

For `draft`, resolve the optional account, author, and environment references against the user's existing settings for this task. Select the known configuration and work from the original workspace. Use a dry run to confirm the resolved account and preparation state. For Markdown, compare the effective author (front matter, then configuration) with the requested author. Surface any change of account, author, or environment before a write. Use the existing draft flow only after explicit write consent. Keep its receipt with the same task, verify the expected account and source revision, and report a draft only for a confirmed remote identity.

See the [synthetic compatibility walkthrough](https://github.com/RbBtSn0w/wechat-publisher/blob/main/docs/skill-handoff-acceptance.md) for reproducible local checks.

## Pause and resume in the same conversation

If setup needs the user's help, pause layout after saving the Markdown and
remembering its absolute path and SHA-256. In the pause reply, show the saved
path, the exact tool missing or incompatible in the export environment, and
the action to make it available. Ask the user to return here and say “Continue
formatting that article” (“继续排刚才那篇”).

Recheck availability and export capabilities in the environment where the
export will run. Reuse the saved path, version, working directory, and assets.
If the user's terminal can run the tool and the Agent environment still
fails, report the failed check and the recovery action for that environment
(for example, start a fresh Agent shell with the installed toolchain on its
PATH). Keep the saved work so the user can continue here after setup. Ask for
a different path or revision only if the file genuinely changed or cannot be
identified from the saved task.

## First preview with the CLI

1. Identify the saved Markdown from the current conversation. Reuse its absolute path, version, and adjacent assets. Follow [the setup pause and resume guidance](#pause-and-resume-in-the-same-conversation) when the user needs to help with setup.
2. In the Agent's execution environment, try `wechat-pub export --help`. If the help describes `--output` as a `standalone HTML preview`, reuse that executable. If only an older CLI is available or the command is missing, check `node --version` and `npm --version`. Node.js must be at least 22.14.0. If the runtime is missing or too old on macOS, direct the user to the [official Node.js LTS installer](https://nodejs.org/en/download). A standard macOS account needs administrator authorization when the installer asks to install. Once the user finishes, recheck Node.js/npm and continue with the original path. A working Node.js in the user's terminal may require a fresh Agent shell to be visible.
3. With compatible Node.js/npm and no compatible installed CLI, prefer `npx --yes @rbbtsn0w/wechat-publisher@latest export --help` and use the same npm package for export if it advertises standalone previews. Follow the execution environment's approval flow for package downloads before using `--yes` to suppress npm's prompt. Global npm installation and PATH changes are optional and must wait for a separate user request. If npm global installation already failed with `EACCES`, continue with `npx`.
4. If the npm stable package still emits an HTML fragment, select a downloadable archive from the [verified first-preview packages](https://github.com/RbBtSn0w/wechat-publisher/issues/43). Verify its published SHA-256 using the [PR preview artifact instructions](https://github.com/RbBtSn0w/wechat-publisher/blob/main/docs/release-train.md#pr-preview-artifacts). If the archive is inaccessible or expired, state that blocker and preserve the source for the next turn.
5. Run `export <source> --output <preview.html>` with the selected executable. Use a durable writable location in the user's workspace, distinct from the source. For a blog post with site-root image paths such as `/assets/photo.png`, run from the blog root and pass the post path (for example, `_posts/article.md`). Ordinary relative images resolve beside the manuscript. Reuse that working directory after setup. A local preview needs no WeChat credentials or draft-box operations.
6. When the selected version advertises a single-file JSON export result, add `--json` to that export. Check the successful exit, the `exported` status, the saved source path and SHA-256, and the returned artifact path. If the receipt includes an artifact SHA-256, compare it with the bytes at that path. With an older standalone exporter, use its successful exit and explicitly chosen output path. In both cases, verify the new HTML is readable and has a UTF-8 declaration before returning its absolute, clickable link in this reply. A failed export can leave an earlier preview at that path; report the failure and keep the manuscript.

### Export commands

Use the original saved path and quote paths that may contain spaces.

```bash
wechat-pub export "/path/to/article.md" --output "/path/to/article-preview.html"
npx --yes @rbbtsn0w/wechat-publisher@latest export "/path/to/article.md" --output "/path/to/article-preview.html"
npx --yes --package="/path/to/verified-preview.tgz" -- wechat-pub export "/path/to/article.md" --output "/path/to/article-preview.html"
```

## WeChat draft box

- Reuse the configured target account. For real draft operations or listing, verify the required configuration and credentials without exposing their values.
- Keep the CLI invocation selected above for draft box commands: `wechat-pub`, `npx --yes @rbbtsn0w/wechat-publisher@latest`, or `npx --yes --package="/path/to/verified-preview.tgz" -- wechat-pub`. If the request starts at the draft box, use an installed CLI that supports the requested command, or check Node.js/npm and use the npm invocation. Verify the command with `--help`; standalone HTML support is required only for local previews.
- Append `sync <post-path> --dry-run` to preflight a draft. For an explicitly requested write, append `sync <post-path>` or `latest <count>`. Append `list [count]` for read-only draft listing.
- Keep interactive overwrite decisions. Use `--force` only when the user intends to overwrite. A successful sync creates or updates a draft.
- Surface preflight failures, media errors, Mermaid degradation, and WeChat API diagnostics. If the command prints “remote write result is unknown”, verify the remote outcome in WeChat before retrying the write.

---
name: wechat-publish-markdown
description: Use wechat-pub to preview Markdown in WeChat Official Account style or work with WeChat drafts. Use for first-time CLI setup, continuing a saved article in the same conversation, local HTML export, draft sync, and draft listing.
---

# WeChat Publish Markdown

For requests to format, preview, or continue an article, produce a local HTML preview. Use WeChat account credentials and draft commands only for an explicit draft-box request.

## First preview and resume

1. Identify the saved Markdown from the current conversation. Reuse its absolute path, version, and adjacent assets. If setup interrupts the task, state which source will be used and give the single action needed to resume. When the user says to continue, recheck the environment in the same conversation and resume with that source. Ask for the path or revision only if it is genuinely unclear or the file changed while setup was pending.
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

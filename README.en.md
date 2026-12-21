**English** | [简体中文](README.md)

# WeChat Post Publisher (`wechat-pub`)

**Local-first, Agent-native CLI to preview Markdown & sync drafts to WeChat Official Accounts.**

Render high-fidelity WeChat Official Account previews locally with **no WeChat AppID required** (supporting Mermaid diagrams, LaTeX math, and inlined local images). When ready to publish, run preflight checks and sync safely to the **WeChat Draft Box only**—never auto-publishing to live followers.

- **No WeChat AppID needed for preview**: `export --output` and macOS-only `--clip` run without `WECHAT_APP_ID` or `WECHAT_APP_SECRET`. Markdown, local images, and LaTeX formulas render locally; uncached Mermaid diagrams request `kroki.io`.
- **Draft Box sync only**: `sync`, `latest`, and `publish-dir` create or update drafts in the WeChat Draft Box; final review and publishing remain human-controlled in WeChat MP.
- **Agent-native workflow**: Ships with [`skills/wechat-publish-markdown`](skills/wechat-publish-markdown/SKILL.md), versioned `--json` receipts, and the [v1 handoff contract](docs/handoff-v1.md).

---

## 🚀 Quickstart (3 Paths)

Requirement: **Node.js >= 22.14.0** (check with `node --version`; install LTS from [nodejs.org](https://nodejs.org/en/download) if needed).

### Path A: AI Agent Skill (Codex / Claude Code)

Install [`skills/wechat-publish-markdown`](https://github.com/RbBtSn0w/wechat-publisher/tree/main/skills/wechat-publish-markdown) in your Agent client, then ask in the same conversation:

> "Use `$wechat-publish-markdown` to format that article for WeChat and generate a local preview only."

The Agent checks the runtime, preserves your source manuscript and adjacent assets, and returns a clickable standalone HTML preview (or runs the Draft Box workflow on explicit request). See [SKILL.md](skills/wechat-publish-markdown/SKILL.md) and [handoff-v1.md](docs/handoff-v1.md).

### Path B: Zero-Credential `npx` Local Preview (No AppID Needed)

Run directly from your blog root or article directory with zero global setup and no WeChat credentials:

```bash
# 1. Cross-platform standalone UTF-8 HTML preview (local images inlined as data URIs)
npx --yes @rbbtsn0w/wechat-publisher@latest export "_posts/article.md" --output "article-preview.html"

# 2. macOS-only: copy rich-text HTML directly to clipboard for pasting into WeChat editor
npx --yes @rbbtsn0w/wechat-publisher@latest export "_posts/article.md" --clip
```

> **Note**: `--clip` is macOS-only (uses `osascript` rich-text pasteboard); use `--output` on Linux or Windows. Add `--strict` to fail fast on preflight warnings or Mermaid/formula render failures.

### Path C: Verified WeChat Draft Box Sync

When you are ready to sync articles into your WeChat Official Account Draft Box:

```bash
# 1. Initialize wechat.config.yml and .env (appends .env to an existing .gitignore; create one if absent)
npx --yes @rbbtsn0w/wechat-publisher@latest init

# 2. Run diagnostics: Node version, .env shadowing, XDG cache, egress IP & Kroki
#    (Pass --check-token to test /cgi-bin/token live; note that issuing a new token invalidates prior tokens for the same AppID)
npx --yes @rbbtsn0w/wechat-publisher@latest doctor

# 3. Preflight locally without calling WeChat write APIs
npx --yes @rbbtsn0w/wechat-publisher@latest sync "_posts/article.md" --dry-run

# 4. Sync to WeChat Draft Box
npx --yes @rbbtsn0w/wechat-publisher@latest sync "_posts/article.md"
```

> **Important**: Add the public egress IP reported by `wechat-pub doctor` to your Official Account's **IP Whitelist** at [mp.weixin.qq.com](https://mp.weixin.qq.com/) (*Settings & Development → Basic Configuration*). See [Troubleshooting Runbooks](docs/runbooks/README.md) if you hit `40164` or `40125`.

---

## 🎨 Built-in Themes (5 Themes)

Select a theme via `--theme <name>` (for `export`) or `style: <name>` in `wechat.config.yml`:

| Theme (`--theme` / `style`) | Style & Best For | Notes |
| :--- | :--- | :--- |
| `wechat-publisher-legacy` | Classic tech blog (default) | Backward-compatible default; in `wechat.config.yml` `style`, `default`, `tech`, and unknown values resolve here (`export --theme` passes values directly to the SDK) |
| `apple` | Apple-inspired minimalism | Clean whitespace, clear hierarchy, and modern system typography |
| `grace` | Editorial & long-form essays | Soft serif styling and comfortable line height for deep reading |
| `geek` | Geek & engineering docs | High-contrast code blocks and compact layout for tutorials and CLI output |
| `modern-tech` | Modern tech publication | Crisp geometric headings and accent cards for product launches and architecture posts |

---

## 🌟 Key Capabilities

- **High-Fidelity WeChat Formatting**: Powered by `@rbbtsn0w/wechat-markdown` with Juice CSS inlining, list-item `<br>` cleanup (eliminating phantom bullets in the WeChat editor), and automatic relative/external link handling.
- **Media & Diagram Pipeline**:
  - Local images are validated by magic bytes: inlined as Base64 `data:` URIs on `export`, or uploaded to WeChat CDN on `sync`.
  - **Mermaid & LaTeX Math**: Mermaid blocks render via remote Kroki (`kroki.io`), while inline/block LaTeX formulas render locally via MathJax + `sharp`. If Kroki is unreachable, Mermaid degrades gracefully to readable placeholders with `MERMAID_RENDER_FAILED` warnings; on local formula errors, `export` emits `FORMULA_RENDER_FAILED` (both fail hard under `export --strict`; `sync` aborts on formula errors).
- **Safe Write & Preflight Boundaries**:
  - **Pre-Upload Preflight Gate**: `publish-dir` and `sync` validate limits, cover images, HTML safety, and code-fence-aware placeholders *before* uploading any permanent WeChat assets.
  - **Single-Attempt Writes**: Read queries retry, while draft writes and media uploads execute at most once. If a network error yields `WRITE_RESULT_UNKNOWN`, verify via `--reconcile` before retrying.
  - **Machine-Readable Receipts**: `sync`, `export`, and `publish-dir` support `--json` receipts—see [sync-result.md](docs/sync-result.md), [publish-dir-result.md](docs/publish-dir-result.md), and [export-result.md](docs/export-result.md).

---

## 📖 Installation & CLI Reference

### Optional: User-Local Installation

Install to `$HOME/.local` without root permissions:

```bash
npm install --global --prefix "$HOME/.local" @rbbtsn0w/wechat-publisher
"$HOME/.local/bin/wechat-pub" --version
```

If your global npm prefix is writable, you can also run `npm install -g @rbbtsn0w/wechat-publisher` and upgrade later with `wechat-pub update` (`--beta` / `--dev`).

### Common Commands

| Command | Description |
| :--- | :--- |
| `wechat-pub doctor [--offline] [--json] [--check-token]` | Check Node version, `.env` shadowing, XDG dirs, egress IP, and Kroki reachability (pass `--check-token` to test `/cgi-bin/token` live) |
| `wechat-pub export <target> --output <file.html> [--theme <name>] [--strict]` | Export standalone UTF-8 HTML preview (supports Markdown files and draft directories) |
| `wechat-pub export <target> --clip [--theme <name>]` | Copy rich-text HTML to system clipboard (macOS only) |
| `wechat-pub init [--draft news\|newspic --output <dir>]` | Initialize `wechat.config.yml` + `.env` or scaffold a `publish-dir` draft directory |
| `wechat-pub sync <post-path> [--dry-run] [--force] [--json]` | Sync a Markdown post to WeChat Draft Box (supports `--content-id` & `--reconcile`) |
| `wechat-pub latest [count] [--dry-run] [--force]` | Batch sync the latest N posts sorted by filename date |
| `wechat-pub publish-dir <dir> [--all] [--dry-run] [--strict] [--json]` | Publish a directory payload (`draft.json` + local images) with `--resume` checkpoints |
| `wechat-pub list [count]` | Read-only listing of recent WeChat drafts |
| `wechat-pub link-article <brief-path> ...` | Locally record a verified published WeChat article URL against a content brief |

---

## 📂 Configuration & XDG Storage

- **Project root**:
  - `wechat.config.yml`: Author, `siteUrl`, `postsDir`, `assetsDir`, and default `style`.
  - `.env`: `WECHAT_APP_ID` and `WECHAT_APP_SECRET` (**never commit to Git**).
- **XDG Cache & State** (respects `XDG_CACHE_HOME` / `XDG_STATE_HOME`, or `WECHAT_PUBLISHER_CACHE_DIR` / `WECHAT_PUBLISHER_STATE_DIR`):
  - `~/.cache/wechat-publisher/`: Ephemeral render caches (`mermaid-cache/`, `formula-cache/`, `remote-image-cache/`, `debug/`).
  - `~/.local/state/wechat-publisher/`: Persistent upload caches and draft state, scoped per Official Account and API endpoint.

---

## 📚 Additional Documentation

- [Troubleshooting Runbooks](docs/runbooks/README.md) — Resolving `40164` IP whitelist, `40125` env shadowing, `WRITE_RESULT_UNKNOWN` reconciliation, and Kroki degradation.
- [Release Train Runbook](docs/release-train.md) — Single-trunk release flow, CI gates, and PR preview artifacts.
- [v1 Handoff Contract](docs/handoff-v1.md) — Content handoff protocol and JSON schemas for AI Agents.

---

*Developed by RbBtSn0w · Licensed under ISC*

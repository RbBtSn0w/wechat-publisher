# `@rbbtsn0w/wechat-publisher` (`wechat-pub`) Launch Copy Kit

> **Scope**: Ready-to-publish GTM copy for X (Twitter), Reddit, and Chinese developer/creator communities (V2EX / 掘金 / 知乎 / 公众号).  
> **Ground Truth**: All commands, flags, themes, error codes, and safety invariants match `README.md`, `README.en.md`, `docs/runbooks/README.md`, `docs/handoff-v1.md`, and `src/commands/doctor.ts`.

---

## 1. X (Twitter) Launch Thread (6 Posts)

### Post 1/6 (Hook + 30s Demo)
> `[Attach: docs/marketing/demo.gif]`

I built `wechat-pub` (`@rbbtsn0w/wechat-publisher`) — a local-first, Agent-native CLI that turns Markdown into WeChat Official Account layouts and syncs safely to the Draft Box.

- Zero WeChat AppID needed for local HTML preview
- Draft Box only (never auto-publishes)
- Built-in diagnostics for `40164` & `40125`

Here is a 30s walkthrough: 🧵👇

### Post 2/6 (Zero-AppID Local Preview)
Most WeChat Markdown tools break `<ul><li>` spacing (phantom bullets in the editor) or force you to configure API secrets just to preview a draft.

With `wechat-pub`, local preview requires zero credentials:

```bash
npx --yes @rbbtsn0w/wechat-publisher@latest export "_posts/article.md" --output "article-preview.html"
```

- 5 built-in themes (`wechat-publisher-legacy`, `apple`, `grace`, `geek`, `modern-tech`)
- Juice CSS inlining + `<ul><li>` cleanup
- Local images inlined as Base64 `data:` URIs
- Mermaid via Kroki & local LaTeX math (or `export --strict` to fail fast)
- macOS `--clip` for rich-text pasteboard

### Post 3/6 (`wechat-pub doctor` for `40164` / `40125`)
When you *do* sync to WeChat, two errors waste hours:
- `40164`: your dynamic home/VPN/CI IP isn't in the MP whitelist
- `40125`: an old `WECHAT_APP_SECRET` in `~/.zshrc` silently shadows `.env`

`wechat-pub doctor` checks Node `>=22.14.0`, `.env` shadowing (including legacy `APP_ID`/`APP_SECRET`), XDG cache/state writability, public egress IP, and Kroki reachability in one shot (`--offline` & `--json` supported; pass `--check-token` to test `/cgi-bin/token` live—note it invalidates previously issued tokens for the same AppID).

### Post 4/6 (Preflight Gate & Draft-Only Safety)
WeChat permanent media quota is finite, and blind retries create duplicate drafts.

So `sync` and `publish-dir` enforce strict boundaries:
1. **Pre-upload preflight gate**: validates limits, cover images, HTML safety, and code-fence-aware placeholders *before* uploading any asset.
2. **Single-attempt writes**: read queries retry; draft writes execute at most once. If a timeout returns `WRITE_RESULT_UNKNOWN`, verify via `--reconcile`.
3. **Draft Box only**: final publish stays human-controlled.

### Post 5/6 (Agent Skill + Handoff Contract + Fubiao Loop)
`wechat-pub` is also built for AI coding agents (Codex / Claude Code):

- Ships with `skills/wechat-publish-markdown`
- Implements `handoff-v1` (`taskId`, `contentId`, SHA-256 manuscript pinning)
- Emits versioned `--json` receipts for `export`, `sync`, and `publish-dir`
- Pairs with `wechat-pub link-article` to close the post-publication Fubiao association loop

### Post 6/6 (Try It Now)
Requires Node.js `>=22.14.0`. Open source under ISC.

Try a zero-credential local preview on any Markdown file right now:

```bash
npx --yes @rbbtsn0w/wechat-publisher@latest export "article.md" --output "preview.html"
```

Repo & runbooks: https://github.com/RbBtSn0w/wechat-publisher

---

## 2. Reddit Launch Posts

### 2.1 `r/SideProject`

**Title**: I built a local-first, Agent-native CLI (`wechat-pub`) to format Markdown for WeChat Official Accounts without needing an AppID for previews

**Body**:
If you have ever tried publishing technical Markdown to a WeChat Official Account, you probably hit two walls:
1. WeChat's rich-text editor mangles pasted HTML—stripping external links, breaking code blocks, and turning `<ul><li>` whitespace into phantom bullets.
2. Automating Draft Box sync via the WeChat MP API is fragile: rotating home/VPN IPs trigger `40164`, stale shell exports shadow `.env` and trigger `40125`, and blind retries after a network timeout can duplicate drafts or burn permanent media quota.

I built **`@rbbtsn0w/wechat-publisher` (`wechat-pub`)** to make both local formatting and Draft Box syncing predictable.

**What it does:**
- **Zero-credential local preview**: `npx --yes @rbbtsn0w/wechat-publisher@latest export "article.md" --output "preview.html"` renders standalone UTF-8 HTML with Juice-inlined CSS, 5 built-in themes (`wechat-publisher-legacy`, `apple`, `grace`, `geek`, `modern-tech`), Base64-inlined local images, local LaTeX math, and Mermaid via Kroki. On macOS, `--clip` writes rich-text HTML directly to the pasteboard.
- **Diagnostics (`wechat-pub doctor`)**: Checks Node.js `>=22.14.0`, `.env` vs `process.env` shadowing (including legacy keys), XDG cache/state writability, public egress IP, and Kroki reachability (`--offline` and `--json` supported; pass `--check-token` to run a live `/cgi-bin/token` probe, which invalidates prior tokens for the same AppID).
- **Safe Draft Box sync only**: `sync`, `latest`, and `publish-dir` only create or update drafts in the WeChat Draft Box—never auto-publishing. A pre-upload preflight gate validates metadata, HTML safety, and code-fence-aware placeholders before uploading any media. Draft writes execute at most once, with `--reconcile` for read-only verification if a write times out (`WRITE_RESULT_UNKNOWN`).
- **Agent-native workflow**: Includes `skills/wechat-publish-markdown` for Codex / Claude Code and versioned `--json` receipts (`handoff-v1`).

**Repo**: https://github.com/RbBtSn0w/wechat-publisher (Node.js `>=22.14.0`, ISC license)

Happy to answer questions about the Juice CSS inlining pipeline, WeChat API edge cases, or the CLI architecture.

---

### 2.2 `r/markdown`

**Title**: `wechat-pub`: Open-source CLI to render GFM, Mermaid, and LaTeX into self-contained WeChat Official Account HTML (zero API credentials needed)

**Body**:
WeChat Official Account's editor does not accept raw Markdown and strips `<style>` blocks, external `<a>` tags, and relative asset paths on paste.

I built **`wechat-pub`** (`@rbbtsn0w/wechat-publisher`) to turn standard GFM Markdown into portable, self-contained HTML tailored for WeChat's constraints—no WeChat credentials required for exports (Markdown, images, and LaTeX render locally; uncached Mermaid diagrams use `kroki.io`):

```bash
npx --yes @rbbtsn0w/wechat-publisher@latest export "_posts/article.md" --output "article-preview.html" --theme apple
```

**Rendering details:**
- **CSS inlining & theme system**: Powered by `@rbbtsn0w/wechat-markdown` + Juice CSS inlining across 5 themes (`wechat-publisher-legacy`, `apple`, `grace`, `geek`, `modern-tech`).
- **`<ul><li>` phantom bullet fix**: Cleans up list-item `<br>` / whitespace artifacts that cause WeChat's editor to render double bullets.
- **Link handling**: Keeps `mp.weixin.qq.com` links clickable and converts external URLs into styled `<span>` elements (with optional endnote/footnote formatting) so WeChat doesn't silently drop them.
- **Self-contained local media**: Local images are validated by magic bytes and inlined as Base64 `data:` URIs in `export` mode (so the output HTML opens anywhere with no broken relative paths).
- **Mermaid & LaTeX**: Renders Mermaid diagrams via Kroki and inline/block LaTeX math locally (MathJax + `sharp`), with graceful fallback placeholders (`MERMAID_RENDER_FAILED` / `FORMULA_RENDER_FAILED`) in `export` or hard failure under `export --strict`.
- **macOS clipboard mode**: `--clip` uses `osascript` (streaming via `stdin` to avoid `ARG_MAX` limits) to copy rich text directly into the WeChat editor.

**Repo**: https://github.com/RbBtSn0w/wechat-publisher (Node.js `>=22.14.0`, ISC)

---

### 2.3 `r/LocalLLaMA`

**Title**: Designing an Agent-native CLI (`wechat-pub`) with SHA-256 manuscript pinning, versioned JSON receipts, and pre-upload preflight gates

**Body**:
When wiring coding agents (Codex, Claude Code, or local tool-calling workflows) to real-world publishing pipelines, two failure modes show up fast:
1. Unstructured stdout that forces the model to guess whether a file export or remote API write actually succeeded.
2. Blind retries on network timeouts that duplicate remote state or leak partial uploads.

I built **`@rbbtsn0w/wechat-publisher` (`wechat-pub`)**—a Markdown-to-WeChat Official Account publisher—with an Agent-native contract (`handoff-v1`) and deterministic safety boundaries:

- **Zero-credential local preview**: Agents can run `wechat-pub export <target> --output <file.html> --json` with no WeChat credentials. The receipt returns `status: "exported" | "failed"`, source path + SHA-256, and artifact path + SHA-256 so the caller can verify exact byte integrity before presenting a link.
- **Structured diagnostics (`wechat-pub doctor --json`)**: Reports Node `>=22.14.0` status, `.env` vs shell `process.env` shadowing (`40125`), XDG cache/state writability, egress IP (`40164`), and Kroki health in a single `schemaVersion: 1` JSON payload (supports `--offline`; `--check-token` opts into a live `/cgi-bin/token` check, noting token invalidation).
- **Pre-upload preflight gate**: `sync --dry-run` and `publish-dir --dry-run` run code-fence-aware placeholder scans, byte-limit checks, and path containment checks (`fs.realpathSync`) *before* any remote media upload occurs.
- **Single-attempt writes + reconciliation**: Read queries retry; remote draft writes execute at most once. On an ambiguous timeout (`WRITE_RESULT_UNKNOWN`), the CLI halts and requires explicit read-only reconciliation (`--reconcile`) rather than retrying blindly.
- **Draft Box only**: The CLI never auto-publishes to live followers.

Includes a ready-to-use Agent skill (`skills/wechat-publish-markdown/SKILL.md`) and JSON Schemas in `docs/`.

**Repo**: https://github.com/RbBtSn0w/wechat-publisher (ISC License)

---

## 3. Chinese Dev & Creator Community Posts (V2EX / 掘金 / 知乎 / 公众号)

### 3.1 Post 1: Ready-to-Publish Markdown Draft (Dogfoodable via `wechat-pub`)

> **Usage**: Copy the Markdown below into a `.md` file and run `wechat-pub export` or `wechat-pub sync --dry-run` directly—no `[TODO]` placeholders or broken `local://` paths.

---

# 写给技术作者的公众号排版工具：零凭证本地预览、`40164` 一键诊断与 Agent 原生工作流

写技术文章发微信公众号，最消耗精力的往往不是写稿本身，而是发布前的“最后一公里”：

1. **排版失真**：从编辑器复制 Markdown 到公众号后台，`<ul><li>` 列表莫名其妙多出空心黑点、外链被吞、代码块样式错乱。
2. **预览门槛高**：很多工具必须先配置公众号 `AppID` 和 `AppSecret` 才能走通流程，只想本地看一眼排版效果也要折腾凭证。
3. **API 报错玄学**：好不容易配好 `.env`，一同步就撞上 `40164`（公网出口 IP 不在白名单）或 `40125`（Shell 环境变量悄悄覆盖了 `.env`）。

为了把这些重复踩坑的环节工程化，我做了一个 **Local-first、Agent-native** 的开源 CLI 工具：**`wechat-pub`（`@rbbtsn0w/wechat-publisher`）**。

---

## 一、零凭证本地预览：不需要微信 AppID

如果你只是想把本地 Markdown 排成公众号样式，**完全不需要注册或配置任何微信凭证**。只要本机有 Node.js（`>= 22.14.0`），一行 `npx` 就能跑：

```bash
# 导出跨平台独立 HTML 预览（本地图片自动内联为 Base64 data URI）
npx --yes @rbbtsn0w/wechat-publisher@latest export "_posts/article.md" --output "article-preview.html" --theme apple

# macOS 专属：直接把富文本 HTML 写入系统剪贴板，去公众号后台 Cmd+V 即可
npx --yes @rbbtsn0w/wechat-publisher@latest export "_posts/article.md" --clip --theme apple
```

在排版管道里，它做了几件专门针对公众号编辑器的事：

- **自动清理 `<ul><li>` 多余黑点**：基于 `@rbbtsn0w/wechat-markdown` 与 Juice CSS 内联化，消除微信编辑器解析列表换行时产生的幽灵黑点。
- **5 套内置主题**：提供 `wechat-publisher-legacy`（默认经典技术风）、`apple`（极简阅读风）、`grace`（优雅长文风）、`geek`（极客工程风）和 `modern-tech`（现代科技风）。
- **Mermaid 与 LaTeX 公式**：Mermaid 代码块通过远程 Kroki（`kroki.io`）渲染为静态图片，行内/块级 LaTeX 公式通过本地 MathJax + `sharp` 渲染。Kroki 不可用时 Mermaid 默认降级为可读占位并给出 `MERMAID_RENDER_FAILED` 警告；`export` 在公式本地渲染失败时输出 `FORMULA_RENDER_FAILED`（加 `export --strict` 可硬失败；`sync` 遇公式错误会中止该篇）。
- **独立便携导出**：`export --output` 会将校验过魔数的本地图片内联为 Base64 `data:` URI，生成的单个 HTML 文件发给任何人都能直接打开预览。

---

## 二、`wechat-pub doctor`：专治 `40164` 与 `40125`

当你需要把文章同步到公众号草稿箱时，最常见的两个拦路虎是：

- **`40164`（`invalid ip ... not in whitelist`）**：家里宽带、公司网络或 VPN 切换后公网 IP 变了，微信 API 直接拒收 `getAccessToken`。
- **`40125`（`invalid appsecret`）**：明明 `.env` 里填的是最新 `AppSecret`，但因为 `~/.zshrc` 或当前终端会话里 `export` 过旧变量，`dotenv` 不会覆盖已有环境变量，导致一直报错。

现在只需在同步前跑一次诊断：

```bash
npx --yes @rbbtsn0w/wechat-publisher@latest doctor
```

`wechat-pub doctor` 会按顺序检查 6 项环境与连通性指标（支持 `--offline` 离线模式和 `--json` 结构化输出）：

1. **Node.js 运行时**：校验是否满足 `>= 22.14.0`。
2. **`.env` 变量覆盖检测**：对比当前 Shell `process.env` 与项目 `.env` 中的 `WECHAT_APP_ID` / `WECHAT_APP_SECRET`，发现覆盖直接给出 `unset` 修复命令。
3. **XDG 缓存与状态目录**：验证 `~/.cache/wechat-publisher/` 和 `~/.local/state/wechat-publisher/` 是否可写。
4. **公网出口 IP 探测**：自动获取当前出口 IPv4，并给出微信公众平台「设置与开发 → 基本配置 → IP白名单」入口提示。
5. **可选 Token 实测（`--check-token`）**：默认跳过 `/cgi-bin/token` 以避免使同 AppID 下其他服务持有的旧 token 失效；需要实测凭证时显式追加 `--check-token`（未配置凭证时明确提示本地预览已就绪）。
6. **Kroki 连通性探测**：检查 `https://kroki.io/health`，提前确认图表渲染服务是否可达。

---

## 三、Agent 原生集成：在 Codex / Claude Code 中直接排版

`wechat-pub` 不只给人类敲命令行用，也原生内置了 [`skills/wechat-publish-markdown`](https://github.com/RbBtSn0w/wechat-publisher/tree/main/skills/wechat-publish-markdown) Skill 与 `handoff-v1` 交接契约。

把 Skill 安装到 Codex 或 Claude Code 后，写完文章可以直接在对话里说：

> 「用 `$wechat-publish-markdown` 把刚才那篇稿排成公众号样式，只生成本地预览。」

Agent 会复用当前会话里的原稿路径与 SHA-256 指纹，调用 `export --output ... --json`，核对回执里的 `status: "exported"` 与产物哈希后，把可点击打开的 HTML 链接交还给你。

---

## 四、只写草稿箱，绝不自动群发

如果后续需要通过 CLI 同步到公众号后台，按标准流程执行即可：

```bash
# 1. 初始化 wechat.config.yml 与 .env（若已存在 .gitignore，会自动追加 .env；不存在请手动创建）
npx --yes @rbbtsn0w/wechat-publisher@latest init

# 2. 本地预检（不调用微信写入 API）
npx --yes @rbbtsn0w/wechat-publisher@latest sync "_posts/article.md" --dry-run

# 3. 确认无误后同步至微信草稿箱
npx --yes @rbbtsn0w/wechat-publisher@latest sync "_posts/article.md"
```

`sync`、`latest` 和 `publish-dir` **只会创建或更新微信草稿箱**，最终审核与群发完全由人工在微信公众平台后台完成。同时，所有写入操作在上传任何永久素材前都会先过本地预检门禁，且草稿写入只尝试一次；若遇网络超时返回 `WRITE_RESULT_UNKNOWN`，可通过 `--reconcile` 只读核对后再决定是否继续，避免重复草稿。

项目开源地址（ISC 协议）：https://github.com/RbBtSn0w/wechat-publisher

---

### 3.2 Post 2 Outline: `handoff-v1` + 浮标 (Fubiao) 闭环

- **目标受众**: AI Agent 开发者、自动化工作流与内容分析工具作者
- **核心标题方向**: 《当 AI Agent 接管“写稿到排版”：如何用 `handoff-v1` 协议与浮标打通零丢稿闭环》
- **结构大纲**:
  1. **问题背景**: 多工具协作时，分析工具/编辑器传给 Agent 的上下文容易丢失（路径漂移、改稿后预览了旧版本、回执无法机器校验）。
  2. **`handoff-v1` Brief 契约 (`docs/handoff-v1.md`)**:
     - `taskId` 与 `contentId` 的生命周期边界（同稿改写保留 ID，换稿必须新建 ID）。
     - `manuscript.path` + 小写 SHA-256 锁定原稿字节，避免“所排非所改”。
     - `completion` 三态分工：`preview`、`export`（均走本地导出且零凭证）、`draft`（必须先过账号核对与人工授权）。
  3. **结构化回执与校验 (`export-result-v1` / `sync-result-v1`)**:
     - 通过 `wechat-pub export ... --json` 产出 `receipt`，绑定回 `handoff-preview-result-v1` 信封。
     - 调用方校验：`receipt.status === "exported"`、原稿 SHA-256 一致、产物可读且匹配 `receipt.artifact.sha256`；失败时依据 `nextAction` 恢复（支持 Setup 暂停后同会话恢复）。
  4. **浮标 (Fubiao) 发布后关联闭环 (`wechat-pub link-article` / `docs/article-association.md`)**:
     - 创作者在公众号后台人工确认正式发表后，用 `wechat-pub link-article` 将正式文章链接与 `taskId`、`contentId`、发布账号及原稿版本关联，使草稿槽位与正式文章身份解耦，反哺分析端数据闭环。

---

### 3.3 Post 3 Outline: Pre-Upload Preflight Gate & `publish-dir` 批量架构

- **目标受众**: 工程化团队、高频批量运营与多图文目录工作流用户
- **核心标题方向**: 《微信公众号批量入库的防呆架构：上传前门禁预检、`realpathSync` 隔离与单次写入对账》
- **结构大纲**:
  1. **为什么批量发布不能“边传图边校验”**:
     - 微信公众号永久素材配额有限；如果第 5 步正文校验失败，前 4 步已经上传的封面和配图就会变成孤儿素材浪费配额。
  2. **Pre-Upload Preflight Gate（上传前门禁）**:
     - `publish-dir`（支持单目录与 `--all` 批量发现）和 `sync` 必须先完整跑通 `--dry-run` 级预检，再发起任何远端上传。
     - 校验项覆盖：标题/作者/摘要/字节上限、HTML 安全标签、封面图存在性与魔数校验。
     - **代码围栏感知扫描**：静态检查 `[TODO]`、`local://` 时追踪 ```` ``` ````、`~~~`、`<pre>`、`<code>` 块，避免技术文章里的示例代码触发误报。
  3. **路径安全与 XDG 状态隔离**:
     - 媒体与草稿路径解析使用 `fs.realpathSync` 校验规范路径是否真正落在 `baseDir` 内，防御符号链接逃逸。
     - 按公众号 AppID 与 API 端点隔离 `~/.local/state/wechat-publisher/` 持久化上传缓存，防止跨号串图。
  4. **断点续传与 `WRITE_RESULT_UNKNOWN` 幂等边界**:
     - 查询可重试，写草稿/传素材严格最多尝试一次。
     - 批量任务支持 `--checkpoint <dir>` 与 `--resume`；遇到网络超时触发 `WRITE_RESULT_UNKNOWN` 时立即中断当前批次，引导用 `--reconcile-item <item-dir> --media-id <media-id>` 只读核对后再续传。

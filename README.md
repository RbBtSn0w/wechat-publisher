[English](README.en.md) | **简体中文**

# WeChat Post Publisher (`wechat-pub`)

**Local-first、Agent-native 的 Markdown 到微信公众号排版与草稿箱同步工具。**

无需微信 AppID 即可在本地生成高保真公众号排版预览（支持 Mermaid 图表、LaTeX 公式、本地图片内联）；需要入库时，通过预检与安全边界将文章**仅同步至微信公众号草稿箱**（绝不自动群发或发布）。

- **预览导出零凭证**：`export --output` 与 macOS 专属 `--clip` 无需 `WECHAT_APP_ID` / `WECHAT_APP_SECRET`；Markdown、本地图片与 LaTeX 公式均在本地渲染（未缓存的 Mermaid 图表会请求远程 `kroki.io`）。
- **只写草稿箱，不自动发布**：`sync`、`latest`、`publish-dir` 仅创建或更新微信草稿箱内容，最终审核与群发完全由人工在微信公众平台完成。
- **Agent 原生集成**：内置 [`skills/wechat-publish-markdown`](skills/wechat-publish-markdown/SKILL.md) Skill、结构化 `--json` 回执与 [v1 内容交接契约](docs/handoff-v1.md)。

---

## 🚀 快速开始（3 条路径）

前置要求：**Node.js >= 22.14.0**（可用 `node --version` 检查，低版本请从 [Node.js 官网](https://nodejs.org/en/download) 安装 LTS 版本）。

### 路径 A：AI Agent Skill（Codex / Claude Code）

将 [`skills/wechat-publish-markdown`](https://github.com/RbBtSn0w/wechat-publisher/tree/main/skills/wechat-publish-markdown) 安装到你的 Agent 客户端后，直接在对话中调用：

> 「用 `$wechat-publish-markdown` 把刚才那篇稿排成公众号样式，只生成本地预览。」

Agent 会自动检查环境、保留原稿与配图路径，并生成可点击打开的独立 HTML 预览或执行草稿箱工作流。详情见 [Skill 文档](skills/wechat-publish-markdown/SKILL.md) 与 [v1 交接契约](docs/handoff-v1.md)。

### 路径 B：零凭证 `npx` 本地预览（无需微信 AppID）

无需全局安装、无需配置任何微信凭证，直接在博客根目录或原稿目录运行：

```bash
# 1. 导出跨平台独立 UTF-8 HTML 预览（本地图片自动内联为 data URI）
npx --yes @rbbtsn0w/wechat-publisher@latest export "_posts/article.md" --output "article-preview.html"

# 2. macOS 专属：直接将富文本 HTML 写入系统剪贴板，粘贴到公众号后台即可
npx --yes @rbbtsn0w/wechat-publisher@latest export "_posts/article.md" --clip
```

> **提示**：`--clip` 仅支持 macOS（通过 `osascript` 写入剪贴板富文本）；Linux / Windows 请使用 `--output`。如需在导出阶段对 Mermaid/公式渲染失败或预检告警严格报错，可追加 `--strict`。

### 路径 C：验证并同步至微信草稿箱

当需要将文章写入微信公众号草稿箱时，按以下顺序初始化、诊断并同步：

```bash
# 1. 在博客根目录初始化 wechat.config.yml 与 .env（若已存在 .gitignore，会自动追加 .env；不存在请手动创建并忽略 .env）
npx --yes @rbbtsn0w/wechat-publisher@latest init

# 2. 诊断 Node 版本、.env 变量覆盖、XDG 缓存可写性、出口 IP 与 Kroki 连通性
#    （默认不请求 /cgi-bin/token；如需实测凭证请显式加 --check-token，注意这会使同 AppID 旧 token 失效）
npx --yes @rbbtsn0w/wechat-publisher@latest doctor

# 3. 本地预检（不调用微信写入 API，可输出本地调试 HTML）
npx --yes @rbbtsn0w/wechat-publisher@latest sync "_posts/article.md" --dry-run

# 4. 确认无误后同步至微信草稿箱
npx --yes @rbbtsn0w/wechat-publisher@latest sync "_posts/article.md"
```

> **重要**：请在[微信公众平台后台](https://mp.weixin.qq.com/)「设置与开发 → 基本配置 → IP白名单」中添加 `wechat-pub doctor` 检测到的公网出口 IP。常见问题见 [故障排查手册](docs/runbooks/README.md)。

---

## 🎨 排版主题（5 套内置主题）

通过 `--theme <name>`（用于 `export`）或在 `wechat.config.yml` 中配置 `style: <name>` 选择主题：

| 主题名称 (`--theme` / `style`) | 适用场景与视觉风格 | 说明 |
| :--- | :--- | :--- |
| `wechat-publisher-legacy` | 经典技术博客风（默认） | 向后兼容默认主题；在 `wechat.config.yml` 的 `style` 中，`default`、`tech` 或未识别值均回退至此主题（`export --theme` 会直接透传给 SDK） |
| `apple` | Apple 极简阅读风 | 克制留白、清晰层级与现代系统字体排版 |
| `grace` | 优雅长文与专栏风 | 柔和衬线与舒适行距，适合深度阅读与随笔 |
| `geek` | 极客与工程文档风 | 高对比代码块与紧凑结构，适合技术教程与命令行输出 |
| `modern-tech` | 现代科技风 | 清爽几何标题与高亮卡片，适合产品发布与架构解析 |

---

## 🌟 核心能力

- **高保真公众号排版**：基于 `@rbbtsn0w/wechat-markdown` 进行 GFM 渲染与 CSS 内联化（Juice），自动修复微信编辑器列表多余黑点问题，并将站内相对链接与外链转换为符合微信规范的样式或文末脚注。
- **媒体与图表管道**：
  - 本地图片自动验证真实内容：导出时内联为 Base64 `data:` URI；同步草稿时上传至微信 CDN 并替换路径。
  - **Mermaid 与 LaTeX 公式**：Mermaid 代码块通过远程 Kroki（`kroki.io`）渲染，LaTeX 公式通过本地 MathJax + `sharp` 渲染为静态图片。Kroki 不可用时 Mermaid 降级为可读占位并输出 `MERMAID_RENDER_FAILED` 警告；`export` 在公式本地渲染失败时输出 `FORMULA_RENDER_FAILED`（`export --strict` 下两者均硬失败；`sync` 遇公式错误会中止该篇）。
- **安全写入与防重边界**：
  - **预检先行**：`publish-dir` 与 `sync` 在上传任何永久素材前完成本地门禁预检（标题、作者、摘要、字节限制、HTML 安全标签、代码围栏感知的占位符扫描）。
  - **单次写入语义**：查询可重试，草稿创建/更新与素材上传仅尝试一次；若网络异常触发 `WRITE_RESULT_UNKNOWN`，可通过 `--reconcile` 只读核对后再继续。
  - **结构化回执**：`sync`、`export`、`publish-dir` 均支持 `--json` 输出版本化机器回执，详见 [单稿回执](docs/sync-result.md)、[目录批次回执](docs/publish-dir-result.md) 与 [导出回执](docs/export-result.md)。

---

## 📖 安装与常用命令

### 可选：本地长期安装

无需全局 root 权限即可安装到用户目录：

```bash
npm install --global --prefix "$HOME/.local" @rbbtsn0w/wechat-publisher
"$HOME/.local/bin/wechat-pub" --version
```

若全局目录可写，也可运行 `npm install -g @rbbtsn0w/wechat-publisher`，之后使用 `wechat-pub update`（或 `--beta` / `--dev`）升级。

### 常用命令速查

| 命令 | 说明 |
| :--- | :--- |
| `wechat-pub doctor [--offline] [--json] [--check-token]` | 一键检查 Node 版本、`.env` 覆盖、XDG 目录、公网 IP 与 Kroki 连通性（加 `--check-token` 才请求 `/cgi-bin/token` 实测凭证） |
| `wechat-pub export <target> --output <file.html> [--theme <name>] [--strict]` | 导出独立本地 HTML 预览（支持 Markdown 与草稿目录） |
| `wechat-pub export <target> --clip [--theme <name>]` | 复制富文本 HTML 到剪贴板（仅 macOS） |
| `wechat-pub init [--draft news\|newspic --output <dir>]` | 初始化项目配置（`wechat.config.yml` + `.env`）或生成 `publish-dir` 图文目录模板 |
| `wechat-pub sync <post-path> [--dry-run] [--force] [--json]` | 同步单篇 Markdown 到微信草稿箱（支持 `--content-id` 绑定与 `--reconcile` 核对） |
| `wechat-pub latest [count] [--dry-run] [--force]` | 按日期倒序批量同步最近 N 篇文章 |
| `wechat-pub publish-dir <dir> [--all] [--dry-run] [--strict] [--json]` | 发布目录 DSL（`draft.json` + 本地图片）到微信草稿箱，支持断点续传 `--resume` |
| `wechat-pub list [count]` | 只读查询微信草稿箱最近列表 |
| `wechat-pub link-article <brief-path> ...` | 本地记录已核验的正式发表文章链接 |

---

## 📂 配置与 XDG 存储目录

- **项目目录**：
  - `wechat.config.yml`：作者、博客 `siteUrl`、`postsDir`、`assetsDir` 与默认排版 `style`。
  - `.env`：`WECHAT_APP_ID` 与 `WECHAT_APP_SECRET`（**切勿提交到版本库**）。
- **XDG 缓存与状态目录**（遵循 `XDG_CACHE_HOME` / `XDG_STATE_HOME`，亦可通过 `WECHAT_PUBLISHER_CACHE_DIR` / `WECHAT_PUBLISHER_STATE_DIR` 覆盖）：
  - `~/.cache/wechat-publisher/`：临时渲染缓存（`mermaid-cache/`、`formula-cache/`、`remote-image-cache/`、`debug/`）。
  - `~/.local/state/wechat-publisher/`：持久化上传缓存与草稿状态（按公众号与 API 地址隔离）。

---

## 📚 延伸文档

- [故障排查手册（Runbooks）](docs/runbooks/README.md) — `40164` IP 白名单、`40125` 环境变量覆盖、`WRITE_RESULT_UNKNOWN` 对账与 Kroki 降级排查。
- [发布列车规范（Release Train）](docs/release-train.md) — 主干发布流、CI 校验与 PR 预览产物说明。
- [v1 内容交接契约](docs/handoff-v1.md) — 面向 AI Agent 与外部工作流的交接协议与 Schema。

---

*Developed by RbBtSn0w · Licensed under ISC*

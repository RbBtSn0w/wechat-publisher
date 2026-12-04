# WeChat Post Publisher (CLI)

这是一个基于 Node.js (TypeScript) 开发的高保真、自动化命令行工具，专门用于将 Jekyll 或其他标准 Markdown 博客文章一键同步至微信公众号的**草稿箱**。

它深度解决了微信公众号后台排版中**“本地图片无法直接使用”**、**“外部 CSS 样式被过滤”**以及**“Mermaid 图表不兼容”**等博主最痛苦的问题。

## 🚀 快速开始

把 [wechat-publish-markdown Skill 的安装地址](https://github.com/RbBtSn0w/wechat-publisher/tree/main/skills/wechat-publish-markdown) 发给 Codex，请它安装。装好后在原对话说：「用 `$wechat-publish-markdown` 把刚才那篇稿排成公众号样式，只生成本地预览。」

## 从原稿到公众号预览

已有 Markdown 和配图时，可以直接交给 wechat-pub。它负责公众号排版、处理正文图片并导出 HTML。在支持独立预览的版本上，这一步只需要本地原稿和素材。想把文章送进微信草稿箱时，再选择目标账号并授权写入。

选题也可以来自浮标。浮标让你在选用的 Agent 里查询已保存的公众号数据，核对账号、日期、参考文章和缺失指标。你决定哪条观察值得写、写给谁，在**完成分析的同一段对话**里让 Agent 把文章存为 Markdown。[浮标的分析工作流](https://fubiao.rbbtsn0w.me/#workflow)

稿件保存后，说「帮我排刚才那篇，只要本地预览」。如果需要准备工具，按首篇预览指南操作，再回到原对话说「继续排刚才那篇」。请 Agent 从原路径导出，并把可打开的 HTML 链接放在本次制作回复里。关掉预览后，从同一条回复再次打开即可。[首篇预览与工具准备](#1-在-mac-上预览第一篇稿)

文章在微信正式发表后，保留公众号和正式文章链接。等浮标采到对应数据，可以在 Agent 里复盘这篇文章，把你选中的观察带入下一稿。

## 🌟 核心特性

### 1. 🚀 自动化发布流
- **一键同步**：解析本地 Markdown 及其 Front-matter，自动创建或更新微信草稿。
- **批量同步 (`latest`)**：支持按日期倒序自动同步最近的 N 篇文章，极大提升效率。
- **智能防重复**：基于文章标题智能检索草稿箱，支持交互式确认或 `--force` 强制覆盖更新。

### 2. 🖼️ 强大媒体处理管道
- **自动化图片同步**：自动提取正文图片并上传至微信 CDN，并在原文中完成路径替换。
- **封面图管理**：自动上传 Front-matter 指定的封面图作为微信永久素材。
- **🧜 Mermaid 引擎**：自动识别 Mermaid 代码块并转换为静态图片，确信流程图、时序图在手机端完美显示。
- **智能缓存系统**：按公众号与 API 地址隔离上传记录，使用 `.temp/resource-cache-v2` 独立条目缓存，避免不同账号误用素材。

### 3. 🎨 高保真排版兼容
- **结构保真渲染**：采用 GitHub 风格（GFM）样式表，确保本地预览与手机端效果高度一致。
- **CSS 内联化 (Inlining)**：使用 `Juice` 将样式直接注入标签，绕过微信对外部样式的严格限制。
- **列表兼容补丁**：深度剔除 `<ul>`/`<ol>` 与 `<li>` 标签间的换行符（`\n`），彻底修复微信编辑器自动插入 `<section><br></section>` 导致的多余黑点（Phantom Bullets）问题；同时调整 `list-style-position` 确保移动端缩进呈现完美对齐。
- **绝对链接转换**：自动将站内相对链接转换为绝对链接（基于 `siteUrl` 配置）。
- **健壮性净化**：自动移除 `id`、`class` 属性，并在同步前报告超限字段，避免静默截断内容。

### 4. 🛡️ 稳定同步边界
- **微信门禁预检**：同步前检查标题、作者、摘要、正文字符数/字节数、封面和 HTML 安全标签。
- **外链图片归一化**：正文中的 HTTP/HTTPS 图片会先下载，再上传到微信正文图床；资源失败时不会创建缺图草稿。
- **上传限制预检**：正文图床仅接收小于 1 MiB 的 JPEG/PNG；封面和图片消息使用永久素材接口，保留不超过 2 MiB 的 JPEG/PNG/GIF。格式、真实图片内容和大小均在写入前检查；导出格式支持范围独立于上传限制。
- **公式图片化**：行内 `$...$` 和块级 `$$...$$` 公式转换为 PNG 后上传微信。
- **Mermaid 可降级**：Kroki 暂时不可用时保留可读占位，并在命令输出中报告降级资源。
- **不支持语法硬失败**：footnote、未适配 GFM Alert 等可能丢失语义的扩展会在远端调用前报告文件和行号。
- **批量失败可恢复**：`latest` 会继续处理后续文章，最后以成功/失败数量汇总，并在有失败时返回非零状态。

## 🔄 流程图 (Workflow)

### 开发者发布流 (CI/CD & Semantic Release)
```text
Feature/Fix branch -> reviewed squash PR -> main
                                         |
                           Friday/manual verification
                                         |
                       default-off stable publication
```

`main` 是唯一集成分支；普通 CI 与 PR 不发布。周五 07:00 UTC（北京时间 15:00）和手动入口复用候选验证与产物校验，稳定包通过同一归档发布到 npm 与 GitHub Packages。只有显式配置 `RELEASE_ENABLED=true` 才能启用；历史提交校验阻塞解除前保持禁用。版本和标签仅由 semantic-release 计算，不再运行 promotion、sync、beta 或 PR preview 发布。启用前置条件和部分发布恢复见 [Release train runbook](docs/release-train.md)。

### 写入安全与本地预检

- 查询可有限重试；创建、更新草稿及素材上传只尝试一次。网络故障后出现 `WRITE_RESULT_UNKNOWN` 时，应先在微信后台核对结果，再决定是否重试；`latest` 会停止当前批次。
- 先准备全部资源并检查可确定的错误，再上传。`publish-dir --all` 会先预检所有目录。覆盖确认取消时不上传素材。
- 最终 CDN URL 长度只能在上传后确认；真实 payload 仍会复检，临界超限可能留下已上传素材。工具会报告情况，不自动删除素材或回滚远端写入。
- Markdown 与 JSON 导出的本地图片都会验证真实内容并内联为 data URI；读取失败直接终止，技术代码示例保持原文。远端图片 URL 保持原有行为。SVG、未压缩 Windows BMP 会转换为 PNG，BMP 转换不再依赖 macOS；BMP 上限为 64 MiB、1600 万像素，压缩、bitfield 与 OS/2 编码会明确拒绝。
- 导出支持 Markdown 引用式图片；发布时请使用行内图片语法 `![说明](image.png)`。渲染后未被准备阶段绑定的图片会在任何微信上传前报错，避免遗漏资源。
- 旧缓存保留，不猜测其账号归属，也不自动导入新命名空间。升级后首次发布可能重新上传；缓存落盘失败会告警，但不会丢弃本次成功结果。多进程使用同一素材仍不承诺仅上传一次。

### 用户使用流 (CLI & WeChat Sync)
```text
      [ User Blog Project Root ]
      /           |            \
     /            |             \
[ .env ]  [ wechat.config.yml ] [ _posts/*.md ]
(Secrets)   (Public Config)      (Content)
    |             |                 |
    | gitignore   | git commit      |
    |             |                 |
    +-------------+-----------------+
                  |
         [ Run: wechat-pub sync ]
                  |
                  v
+---------------------------------------+
| wechat-publisher CLI Engine           |
|                                       |
|  1. Load Config (Merge Env + YAML)    |
|  2. Parse Markdown & Front-matter     |
|  3. Image Pipeline:                   |
|     - Local Img -> Upload to WeChat   |
|     - Mermaid   -> Render & Upload    |
|  4. High-Fidelity Rendering:          |
|     - HTML + CSS Inlining (Juice)     |
|     - Fix List Items (Remove <br>)    |
+---------------------------------------+
                  |
                  v
       [ WeChat API Server ]
                  |
        +---------+---------+
        |                   |
 [ Material Lib ]    [ Draft Box ]
 (Permanent Imgs)    (Final Post)
```

集成方可使用[内容交接契约和公开兼容样例](docs/handoff-v1.md)，从原 Agent 任务继续已保存的稿件并回传可核对的结果。

## 手动使用 CLI

<a id="在-mac-上安装-cli-并预览第一篇稿"></a>

### 1. 在 Mac 上预览第一篇稿

首次排版，默认用 `npx` 运行 wechat-pub。它会在需要时把 CLI 下载到 npm 缓存，无需全局安装或修改 PATH。本地预览也无需微信 AppID 或 AppSecret。

如果正在和 Codex 写稿，在原对话说「继续排刚才那篇，只生成本地预览」。Agent 应在自己的执行环境检查工具，复用之前保存的 Markdown 路径，并返回可以重新打开的本地文件链接。如果已装的 `wechat-pub` 在 `export --help` 中显示 `standalone HTML preview`，可以直接用它导出。

#### 检查 Node.js 和 npm

```bash
node --version
npm --version
```

CLI 需要 Node.js 22.14.0 或更高版本。如果命令不存在或 Node.js 版本过低，从 [Node.js 官网](https://nodejs.org/en/download) 下载 macOS 的 LTS 安装包。标准账户在安装向导点「安装」后，需要管理员的用户名和密码。安装完成后，打开新的终端窗口，再检查版本。

#### 用 npx 导出并打开预览

先检查 npm 稳定版的导出能力。`--yes` 允许 npm 在首次运行时下载指定包。

```bash
npx --yes @rbbtsn0w/wechat-publisher@latest export --help
```

如果 `--output` 的说明包含 `standalone HTML preview`，在博客根目录运行下面的示例，把 `_posts/article.md` 换成实际原稿路径。正文里的 `/assets/photo.png` 从博客根目录查找，`images/photo.png` 从原稿所在目录查找。独立 Markdown 稿使用随稿配图时，可以在原稿目录运行，把输入改为 `article.md`。

```bash
npx --yes @rbbtsn0w/wechat-publisher@latest export "_posts/article.md" --output "article-preview.html" &&
  open "article-preview.html"
```

#### 正式版尚未包含修复时，用 PR 预览包

如果帮助里只有旧版的 `--output` 说明，直接打开导出的中文稿可能出现乱码。打开 [首篇预览的已验证包记录](https://github.com/RbBtSn0w/wechat-publisher/issues/43)，选一份仍可下载的 `.tgz`，按 [PR 预览包说明](docs/release-train.md#pr-preview-artifacts) 对照该包回执核对 SHA-256。把包路径换成下载文件的绝对路径，在上一步选定的工作目录用同一份原稿继续。

```bash
npx --yes --package="/absolute/path/to/wechat-publisher-preview.tgz" -- wechat-pub export "_posts/article.md" --output "article-preview.html" &&
  open "article-preview.html"
```

#### 可选：长期安装 CLI

确认 npm 稳定版已包含修复后，经常使用的 Mac 用户可以把 CLI 安装到自己的目录，无需管理员权限。

```bash
npm install --global --prefix "$HOME/.local" @rbbtsn0w/wechat-publisher &&
  "$HOME/.local/bin/wechat-pub" export --help
```

之后可以直接用 `"$HOME/.local/bin/wechat-pub"` 运行命令。如果 npm 的全局安装目录对当前账户可写，也可以用 `npm install -g @rbbtsn0w/wechat-publisher`。遇到 `EACCES` 时，可以改用上面的用户目录安装，或在相同的工作目录用 `npx` 继续导出。

#### 从源码安装（适合开发者）
```bash
git clone https://github.com/RbBtSn0w/wechat-publisher.git
cd wechat-publisher
npm install
npm run build
npm link --force
```

### 2. 更新已安装的 CLI

只用 `npx` 预览过的用户可以跳过此节，直接运行后面的 `npx` 命令。`@latest` 会选择当前稳定版。兼容 CLI 已在 PATH 上时，可用 `wechat-pub` 替换示例中的 `npx --yes @rbbtsn0w/wechat-publisher@latest`。按[长期安装](#可选长期安装-cli)说明安装到用户目录时，也可使用 `"$HOME/.local/bin/wechat-pub"`。

如果 CLI 装在 `~/.local`，用原来的安装前缀更新，以便写入同一目录：

```bash
npm install --global --prefix "$HOME/.local" @rbbtsn0w/wechat-publisher@latest
```

如果 CLI 已全局安装且安装目录可写，可用以下自我更新命令：
```bash
# 升级到最新稳定版本
wechat-pub update

# 升级到最新 Beta 版本
wechat-pub update --beta

# 升级到最新开发版本 (next)
wechat-pub update --dev

# 升级到指定 tag 或版本
wechat-pub update --tag canary
```

### 3. 项目初始化
在您的**博客项目根目录**运行：
```bash
npx --yes @rbbtsn0w/wechat-publisher@latest init
```

### 4. 创建图文目录模板

`init --draft` 用于创建可交给 `publish-dir` 的目录 payload，不会调用微信 API。

```bash
# 标准长文章：目标目录中需已有封面图片
npx --yes @rbbtsn0w/wechat-publisher@latest init \
  --draft news \
  --output ./wechat-drafts/my-article \
  --title "文章标题" \
  --content "<p>文章正文</p>" \
  --cover cover.jpg

# 图片消息：自动按文件名顺序枚举目标目录中的 JPG、PNG、GIF
npx --yes @rbbtsn0w/wechat-publisher@latest init \
  --draft newspic \
  --output ./wechat-drafts/my-gallery \
  --title "图片合集" \
  --content "图片说明"
```

在交互式终端中可以省略标题、正文、封面或图片列表，CLI 会逐项询问。非交互环境缺少必填值时会直接报错并列出对应参数。已有 `draft.json` 默认不会覆盖；确认覆盖时显式添加 `--force`。

生成后可以先用 `--dry-run` 在本地验证。单目录和 `--all` 批量试跑都会按正式发布使用的 `limits` 检查文章，试跑无需微信凭证。若发布时用 `--config` 指定配置文件，试跑时也传入同一路径。

```bash
npx --yes @rbbtsn0w/wechat-publisher@latest publish-dir ./wechat-drafts/my-gallery --dry-run
```

### 5. 配置参数
编辑生成的 `wechat.config.yml`：
```yaml
author: "博主名称"
siteUrl: "https://your-blog.me" # 必填：用于修复博文内相对链接
postsDir: "_posts"             # 博客文章目录
assetsDir: "assets"            # 静态资源根目录
```

同时，在生成的 `.env` 文件中配置您的凭证（`init` 命令会自动尝试将 `.env` 添加到 `.gitignore`）：
```env
WECHAT_APP_ID=您的微信AppID
WECHAT_APP_SECRET=您的微信AppSecret
```
*提示：请务必将运行机器的 IP 加入[微信公众平台后台的“IP白名单”](https://developers.weixin.qq.com/console/product/mp/wx1ef3c52fafa09019?tab1=basicInfo&tab2=dev)。*

## 📖 常用命令

> **注意**：请始终在您的博客项目根目录下运行以下指令。
> 只用过 `npx` 时，将下列业务命令的 `wechat-pub` 替换为 `npx --yes @rbbtsn0w/wechat-publisher@latest`。用户目录安装可替换为 `"$HOME/.local/bin/wechat-pub"`。`update` 按上面的安装方式执行。

- **同步指定文章**：
  ```bash
  wechat-pub sync _posts/2026-03-05-my-post.md
  ```
- **同步最近 5 篇文章（强制覆盖重复）**：
  ```bash
  wechat-pub latest 5 --force
  ```
- **导出可重新打开的本地预览**（需要支持独立 HTML 的版本）

  ```bash
  wechat-pub export "_posts/my-post.md" --output "article-preview.html"
  ```

  在 `_posts/my-post.md` 里用相对路径引用配图时，图片须在原稿所在目录或其子目录中。例如，把图片放在 `_posts/images/photo.png`，正文写 `![配图](images/photo.png)`。

  如果图片放在博客根目录的 `assets/photo.png`，从博客根目录运行上面的命令，正文写 `![配图](/assets/photo.png)`。

- **预检草稿同步**
  ```bash
  wechat-pub sync _posts/my-post.md --dry-run
  ```
  *命令会打印调试 HTML 的位置，供检查同步前的排版。*
  *dry-run 不要求微信凭证；它仍可能访问 Kroki 或外链图片以生成本地预览。*
  单稿需要机器回执时加 `--json`。回执包含原稿摘要、草稿身份及下一步。[单稿回执与公开样例](docs/sync-result.md)
- **列表查询**：
  ```bash
  wechat-pub list 10
  ```
- **目录 DSL 发布（1个 JSON + 图片目录）**：
  加 `--json` 可按目录核对每一稿的来源、微信确认结果和未尝试项。[目录与批次回执](docs/publish-dir-result.md)
  ```bash
  wechat-pub publish-dir ./wechat-drafts/my-draft
  ```
- **创建 `news` / `newspic` 目录模板**：
  ```bash
  wechat-pub init --draft newspic --output ./wechat-drafts/my-gallery
  ```
- **更新 CLI 工具版本**：
  ```bash
  wechat-pub update        # 升级至最新稳定版
  wechat-pub update --beta # 升级至最新 Beta 版
  wechat-pub update --dev  # 升级至最新开发版
  ```

## 📂 本地存储

- `wechat.config.yml`: 基础配置。
- `.env`: 敏感凭证，**请勿提交到版本库**。
- `.temp/resource-cache-v2/`: 按公众号与 API 地址隔离的上传缓存。
- `.wechat-cache.json`: 旧版缓存，保留但不再读取或导入。
- `.mermaid-cache/`: 存储生成的 Mermaid 图片。

---
*Developed by RbBtSn0w*

# ADR-001: XDG State/Cache Directories and Config/Credential Boundaries

- **Status**: Accepted
- **Date**: 2026-12-07
- **Scope**: `@rbbtsn0w/wechat-publisher` runtime paths, configuration layering, and caller repository isolation

## Context

Previously, `src/lib/constants.ts` resolved `getTempDir()` via `getPublisherRoot()` (`path.join(getRepoRoot(), 'wechat-publisher', '.temp')`). Whenever the CLI ran inside a caller repository (for example, a Jekyll blog or standalone content repository), it created a `<cwd>/wechat-publisher/.temp/` directory tree in the caller's working directory.

This coupled tool-owned runtime state to caller repositories and created several recurring problems:

1. **Working-tree pollution**: Running `wechat-pub` in a content repository created untracked `wechat-publisher/.temp/` artifacts inside the caller repo, requiring caller `.gitignore` workarounds and risking accidental commits.
2. **Mixed durability semantics**: Disposable render caches (`mermaid-cache`, `formula-cache`, `remote-image-cache`, `debug`) lived alongside durable cross-run state (`resource-cache-v2`, `wechat-cache.json`), while `DraftBindingStore` (`src/lib/draft-binding-store.ts`) already stored `draft-bindings` under `$XDG_STATE_HOME/wechat-publisher/draft-bindings`.
3. **Blurred config and credential boundaries**: Legacy `.wechat.yml` / `wechat-publisher/.wechat.yml` discovery and inherited shell environment variables could silently shadow project-local `wechat.config.yml` or `.env` files, producing confusing credential mismatches (such as WeChat `40125 invalid appsecret`).

## Decision

### 1. Separate Runtime Cache and Durable State via XDG Base Directories

Runtime directories are moved strictly outside caller repositories into XDG Base Directory locations (with explicit environment variable overrides for tests, CI, and isolated profiles):

- **Cache directory (`getCacheDir()`)** — disposable, recomputable artifacts and debug output:
  1. `WECHAT_PUBLISHER_CACHE_DIR` (used verbatim via `path.resolve` if non-empty)
  2. `$XDG_CACHE_HOME/wechat-publisher` (if `XDG_CACHE_HOME` is non-empty and an absolute path; relative values are ignored per the XDG Base Directory Specification)
  3. `path.join(os.homedir(), '.cache', 'wechat-publisher')` (default)
  - Holds `mermaid-cache/`, `formula-cache/`, `remote-image-cache/`, and `debug/`.
  - `getTempDir()` delegates directly to `getCacheDir()`.

- **State directory (`getStateDir()`)** — durable per-user tool state preserved across invocations:
  1. `WECHAT_PUBLISHER_STATE_DIR` (used verbatim via `path.resolve` if non-empty)
  2. `$XDG_STATE_HOME/wechat-publisher` (if `XDG_STATE_HOME` is non-empty and an absolute path; relative values are ignored per the XDG Base Directory Specification)
  3. `path.join(os.homedir(), '.local', 'state', 'wechat-publisher')` (default)
  - Holds `TEMP_PATHS.base` (backing `ResourceCache`'s `resource-cache-v2/`) and `TEMP_PATHS.cacheFile` (`wechat-cache.json`).
  - `DraftBindingStore` (`src/lib/draft-binding-store.ts`) uses `$XDG_STATE_HOME/wechat-publisher/draft-bindings` (or `~/.local/state/wechat-publisher/draft-bindings`) by default unless `--binding-dir` is explicitly supplied; setting `WECHAT_PUBLISHER_STATE_DIR` alone relocates `TEMP_PATHS.base` and `TEMP_PATHS.cacheFile` without moving `DraftBindingStore`.
  - Both `ResourceCache` and `DraftBindingStore` namespace entries by a SHA-256 hash of `(appId, canonicalBaseUrl)` so multiple WeChat accounts or endpoints never collide.

- **Lazy creation and POSIX permissions**:
  - Cache and state directories (and cache subdirectories under `TEMP_PATHS`) are created lazily on access.
  - On non-Windows platforms (`process.platform !== 'win32'`), directories are created with mode `0o700` so cached URLs, debug dumps, and draft binding metadata are readable only by the owning user.

### 2. Preserve `getRepoRoot()` Strictly for Caller Content Resolution

`getRepoRoot()` remains bound to `process.cwd()` (or its parent when invoked from inside a `wechat-publisher` subdirectory) exclusively to resolve caller-owned content inputs such as `_posts/` and `assets/` in `src/lib/processor.ts`. It MUST NEVER be used as a base path for runtime caches or persistent CLI state.

### 3. Config and Credential Separation

- **Non-secret configuration**: Caller repositories own `wechat.config.yml` (or pass `--config <path>`) for non-secret settings (`baseUrl`, `siteUrl`, `postsDir`, `assetsDir`, `author`, `style`, `footnotes`, `limits`, `requestTimeoutMs`, `maxRetries`). Legacy `.wechat.yml` and `wechat-publisher/.wechat.yml` fallbacks are deprecated and produce warnings when shadowed or used.
- **Credentials**: `WECHAT_APP_ID` and `WECHAT_APP_SECRET` are supplied via environment variables or caller-local `.env` (gitignored), never committed to config files and never written into XDG cache or state directories. Diagnostics surface non-secret credential provenance (e.g., `process.env` vs `.env` vs config) without logging secret values.

### 4. Caller Artifact Layering

Artifacts belong to distinct ownership layers:

| Layer | Examples | Owner | Storage Location |
| --- | --- | --- | --- |
| Canonical source | `_posts/`, `assets/` | Caller repo (tracked) | Caller repository |
| Downstream drafts | `wechat-drafts/{articles,cards,ops}` | Caller repo (workspace/workflow) | Caller repository |
| Caller local previews | `.cache/wechat-previews/` | Caller repo (gitignored) | Caller repository |
| Tool ephemeral caches | `mermaid-cache/`, `formula-cache/`, `remote-image-cache/`, `debug/` | `wechat-publisher` | `getCacheDir()` (`$XDG_CACHE_HOME/wechat-publisher`) |
| Tool durable state | `resource-cache-v2/`, `wechat-cache.json`, `draft-bindings/` | `wechat-publisher` | `getStateDir()` (`WECHAT_PUBLISHER_STATE_DIR` or `$XDG_STATE_HOME/wechat-publisher`) for caches; `$XDG_STATE_HOME/wechat-publisher/draft-bindings` (or `--binding-dir`) for `DraftBindingStore` |

## Consequences

- **Zero caller repo pollution**: Running `wechat-pub` in any repository never creates `<cwd>/wechat-publisher/.temp/`.
- **Safe cleanup and migration**: Legacy `<cwd>/wechat-publisher/.temp/` directories in caller repositories can be deleted safely. Ephemeral caches regenerate on demand; users who want to preserve uploaded media mappings can move `resource-cache-v2/` into `$XDG_STATE_HOME/wechat-publisher/resource-cache-v2/`.
- **Testability**: Tests can isolate both cache and state locations via `WECHAT_PUBLISHER_CACHE_DIR` / `WECHAT_PUBLISHER_STATE_DIR` or `XDG_CACHE_HOME` / `XDG_STATE_HOME` without touching user home directories or `process.cwd()`.

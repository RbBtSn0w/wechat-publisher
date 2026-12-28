# Troubleshooting Runbooks

Operational runbooks for `@rbbtsn0w/wechat-publisher`. Run `wechat-pub doctor` first to diagnose Node.js version, `.env` shadowing, XDG directory permissions, egress IP, and Kroki reachability. Pass `--check-token` only when you explicitly want to test WeChat credentials (note: requesting a new `/cgi-bin/token` invalidates previously issued tokens for the same AppID).

---

## 1. Error `40164`: IP Not in WeChat Whitelist

### Symptom
`sync`, `latest`, `list`, `publish-dir`, or `doctor` fails with WeChat API error `40164` (`invalid ip ... not in whitelist`).

### Cause
WeChat Official Account API rejects `access_token` requests from any public egress IP not registered in the Official Account's **IP Whitelist**. Dynamic home/office broadband, VPNs, or CI runners often rotate egress IPs.

### Resolution
1. When a `40164` error occurs, check the CLI error output first: when WeChat returns a valid source IP in `40164`, the CLI extracts and displays it directly (without exposing raw `errmsg`). You can also detect your current public egress IP with:
   ```bash
   wechat-pub doctor
   # or directly:
   curl -s https://api.ipify.org
   ```
   > **Split-tunnel proxy / VPN note:** When a split-tunnel proxy or VPN is active, third-party IP lookup endpoints may return a proxy exit IP while `api.weixin.qq.com` uses your direct egress IP. Always treat the IP reported by WeChat on `40164` as authoritative.
2. Open the WeChat Official Account Platform (**[mp.weixin.qq.com](https://mp.weixin.qq.com/)**):
   - Go to **Settings & Development (设置与开发)** → **Basic Configuration (基本配置)** → **IP Whitelist (IP白名单)**.
   - Add the detected public IPv4 address and save.
3. Re-run `wechat-pub doctor --check-token` to verify `/cgi-bin/token` succeeds before retrying `sync`. *(Note: requesting a new token invalidates previously issued tokens for the same AppID.)*

---

## 2. Error `40125`: Invalid AppSecret & Shell Environment Shadowing

### Symptom
API calls fail with `40125` (`invalid appsecret`), even though `.env` contains the expected `WECHAT_APP_ID` and `WECHAT_APP_SECRET`.

### Cause
1. **Shell environment shadowing**: `dotenv` does not overwrite environment variables already exported in the current shell (`process.env`). An outdated `WECHAT_APP_SECRET` or `WECHAT_APP_ID` exported in `~/.zshrc`, `~/.bashrc`, or a parent terminal session silently overrides `.env`.
2. **Rotated or mismatched credentials**: The `AppSecret` was reset in the WeChat MP console or belongs to a different `AppID`.

### Resolution
1. Run `wechat-pub doctor` to check whether `process.env` is shadowing `.env`.
2. Clear shadowed variables in the current shell and re-test (add `--check-token` if you want to verify credentials against `/cgi-bin/token`, noting that it invalidates previously issued tokens for the same AppID):
   ```bash
   unset WECHAT_APP_ID WECHAT_APP_SECRET APP_ID APP_SECRET
   wechat-pub doctor --check-token
   ```
3. If `40125` persists after clearing shell variables, log in to **[mp.weixin.qq.com](https://mp.weixin.qq.com/)** → **Basic Configuration**, verify `AppID`, reset/copy `AppSecret` if needed, update `.env`, and re-run `wechat-pub doctor --check-token`.

---

## 3. `WRITE_RESULT_UNKNOWN` & Reconciliation (`--reconcile`)

### Symptom
`sync` or `publish-dir` exits with `WRITE_RESULT_UNKNOWN` (or prints `remote write result is unknown`) after a network timeout, connection reset, or mid-flight failure.

### Cause
Read-only WeChat queries retry automatically, whereas remote write operations (creating/updating a draft or uploading media) are attempted **at most once** to prevent duplicate drafts. When a write request times out after dispatch, the CLI cannot know whether WeChat committed the draft.

### Resolution
**Do not blindly re-run `sync` or `publish-dir` before verifying the Draft Box.**

- **For `sync` with `--content-id` (bound drafts)**:
  If the uncertain operation is at the **draft** stage, run read-only reconciliation against the recorded binding:
  ```bash
  wechat-pub sync <post-path> --content-id <id> --reconcile
  ```
  *(Note: Bound `sync --reconcile` is blocked when asset uploads are pending/unknown. Inspect uploaded materials in **[mp.weixin.qq.com](https://mp.weixin.qq.com/)** separately rather than using draft reconciliation for `assets`-stage failures.)*
- **For `publish-dir` runs**:
  If the failure occurred during **asset upload** (`stage: assets`), `--reconcile-item` rejects the item—inspect account materials in **[mp.weixin.qq.com](https://mp.weixin.qq.com/)** separately.
  For **draft**-stage uncertain items:
  1. Check the WeChat Draft Box for the uncertain item's `media_id`.
  2. Reconcile the specific directory with read-only verification using the checkpoint directory. Keep the exact selection and option flags from the original run (`--all`, `--config`, `--strict`) so the checkpoint fingerprint matches:
     ```bash
     # Original run used --all (multi-directory batch):
     wechat-pub publish-dir <batch-dir> --all --checkpoint <checkpoint-dir> --reconcile-item <item-dir> --media-id <media-id>

     # Original run did NOT use --all (single directory):
     wechat-pub publish-dir <draft-dir> --checkpoint <checkpoint-dir> --reconcile-item <item-dir> --media-id <media-id>
     ```
  3. Once reconciled, continue remaining items with `--resume` (again matching the original `--all`, `--config`, and `--strict` flags):
     ```bash
     # Original run used --all (multi-directory batch):
     wechat-pub publish-dir <batch-dir> --all --checkpoint <checkpoint-dir> --resume

     # Original run did NOT use --all (single directory):
     wechat-pub publish-dir <draft-dir> --checkpoint <checkpoint-dir> --resume
     ```
- **For `latest` or unbound `sync`**:
  `latest` halts the current batch on `WRITE_RESULT_UNKNOWN`. Check the Draft Box in **[mp.weixin.qq.com](https://mp.weixin.qq.com/)** (or run `wechat-pub list 10`) to confirm whether the draft was created/updated before retrying.

---

## 4. Kroki / Mermaid Degradation (`MERMAID_RENDER_FAILED`)

### Symptom
- `export` logs `MERMAID_RENDER_FAILED` / `FORMULA_RENDER_FAILED` warnings to `stdout` in normal mode, or to `stderr` when `--json` is passed.
- `sync` records `MERMAID_RENDER_DEGRADED` warnings in diagnostics when Mermaid rendering degrades.
- Uncached Mermaid diagrams render as fallback code/placeholder blocks instead of images.
- `export --strict` fails with a non-zero exit code on Mermaid or formula render failures.

### Cause
- **Mermaid diagrams** are rendered via remote Kroki (`https://kroki.io`) when not already cached. Offline environments, corporate firewalls, or temporary Kroki unavailability trigger graceful degradation in normal mode, or hard failure under `export --strict`.
- **LaTeX formulas** are rendered locally by `@rbbtsn0w/wechat-markdown` (MathJax + `sharp`) and do **not** use Kroki or the network. On a local formula render error, `export` warns with `FORMULA_RENDER_FAILED` (or fails under `export --strict`), whereas `sync` aborts the post.

### Cache Locations (XDG)
- **`sync` / `latest`**: Stores rendered Mermaid images in the XDG cache directory:
  `~/.cache/wechat-publisher/mermaid-cache` (respects `$XDG_CACHE_HOME` and `$WECHAT_PUBLISHER_CACHE_DIR`).
  *(Note: Legacy cwd `.mermaid-cache/` and `.temp/resource-cache-v2/` paths are no longer used.)*
- **`export`**: Uses an ephemeral `os.tmpdir()/wechat-publisher-export-*` working directory that is cleaned up automatically on exit.

### Resolution
1. Probe Kroki reachability and XDG cache writability:
   ```bash
   wechat-pub doctor
   ```
2. If offline or behind a proxy, verify HTTPS access to `https://kroki.io` (or configure `HTTP_PROXY` / `HTTPS_PROXY`), then re-run.
3. For `sync`, inspect or clear stale entries in `~/.cache/wechat-publisher/mermaid-cache` if a corrupted render was cached.
4. Use `wechat-pub export <post.md> --output preview.html --strict` in pre-flight checks to ensure degraded diagrams or formulas fail fast instead of slipping into a draft.

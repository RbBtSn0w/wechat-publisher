# Local export result v1

```sh
wechat-pub export "article.md" --output "article preview.html" --json
```

After the CLI accepts the arguments, stdout contains one JSON object with a trailing newline. Human-readable logs and errors go to stderr. Exit status is 0 for `exported` and 1 for `failed`. Help and command-line syntax errors follow the ordinary CLI behavior.

The [v1 schema](export-result-v1.schema.json) covers a single Markdown file exported to a standalone HTML file. `source.sha256` identifies the exact Markdown bytes read, including front matter. It can be null when the input could not be read. `artifact.path` and `artifact.sha256` identify the HTML bytes written by a successful export, including its embedded media. A change to an image can change the artifact digest while the manuscript digest stays the same. Diagnostics have stable codes, optional preflight locations, and human-readable messages.

To reopen a confirmed preview, read the HTML at the returned path and compare its SHA-256 with the receipt. Older v1 preview builds may omit the artifact digest. In that case a caller can record the current file's digest for later comparison. A failed result has `artifact: null` even if an earlier export still exists at the requested path.

## Public fixtures

The [synthetic manuscript](fixtures/export-result-v1/article.md) produces the [successful receipt](fixtures/export-result-v1/exported.json). Requesting a missing manuscript produces the [failure receipt](fixtures/export-result-v1/failed.json). Both examples use `/workspace` as the working directory. The installed-package smoke test substitutes its own absolute directory and compares both CLI results with these fixtures.

## Clipboard and combined output

`wechat-pub export article.md --clip --json` returns a [v2 clipboard receipt](clipboard-result-v2.schema.json). Add `--output preview.html` to request both destinations. File-only calls continue to use v1. Both results identify the same manuscript bytes.

| Clipboard | File | Status | Next action |
| --- | --- | --- | --- |
| Confirmed | Saved or omitted | `copied` | Paste into the editor |
| Confirmed | Failed | `partial` | Paste the confirmed copy |
| Failed | Saved | `partial` | Open the saved preview |
| Failed | Omitted | `failed` | Export to a file |
| Failed | Failed | `failed` | Correct the input or output |
| Unattempted | No artifact | `failed` | Correct the input before trying again |

A platform command must complete successfully before the CLI reports `confirmed`. A strict preflight failure leaves the clipboard untouched. If both destinations were requested, a destination error still allows the other to finish. Success exits 0, partial and failed outcomes exit 1. On macOS, copying and pasting into the WeChat editor are separate operations. Other platforms currently return a failed clipboard result.

The [public copy examples](fixtures/clipboard-result-v2/) use the [v1 manuscript](fixtures/export-result-v1/article.md). The installed CLI test substitutes an isolated clipboard executable. Real editor paste is a separate manual check.

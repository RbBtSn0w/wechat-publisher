# Local export result v1

```sh
wechat-pub export "article.md" --output "article preview.html" --json
```

After the CLI accepts the arguments, stdout contains one JSON object with a trailing newline. Human-readable logs and errors go to stderr. Exit status is 0 for `exported` and 1 for `failed`. Help and command-line syntax errors follow the ordinary CLI behavior.

The [v1 schema](export-result-v1.schema.json) covers a single Markdown file exported to a standalone HTML file. The SHA-256 identifies the exact source bytes read for this run, including front matter. It can be null when the file was not read. It does not fingerprint linked assets or rendering options. The artifact path is emitted after the write succeeds. Diagnostics have stable codes, optional preflight locations, and human-readable messages.

Example with a synthetic input path and digest:

```json
{
  "schemaVersion": 1,
  "status": "exported",
  "source": {
    "path": "/workspace/article.md",
    "sha256": "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef"
  },
  "artifact": { "path": "/workspace/article preview.html" },
  "diagnostics": [],
  "nextAction": "open_preview"
}
```

# Single Markdown draft receipt

`wechat-pub sync article.md --json` emits one JSON line. A live invocation uses the existing WeChat account and write authorization. On a matching title it still asks for confirmation, now on stderr. Entering no or closing stdin cancels before asset uploads. `--force` and `--dry-run` retain their usual meanings.

The [version 1 schema](sync-result-v1.schema.json) identifies the account by its public AppID when available. The source path and SHA-256 identify the exact Markdown bytes used for this invocation. An unreadable source has a null digest. Asset changes can affect the draft independently. Only a confirmed creation or update returns `draft.mediaId` and the zero-based article index. A draft can be reviewed in the target account's Draft Box.

| Status | Evidence and next step |
| --- | --- |
| `validated` | Local dry-run finished. Obtain authorization before writing. |
| `created`, `updated` | WeChat confirmed the operation. Review the identified draft. |
| `cancelled` | The user declined the duplicate update. Keep the existing draft. |
| `preflight_failed` | Correct the configuration, source or referenced media. |
| `rejected` | Check the stage and rejection code. Correct the account or input. |
| `failed` | Lookup or preparation failed. Check account access or already uploaded assets. |
| `uncertain` | A dispatched write could have committed. Inspect the account's assets or drafts before retrying. |

`stage` identifies preflight, draft lookup, asset preparation or draft write. Errors include a stable diagnostic code. The response excludes credentials and raw remote error text. Cancellation, validation and confirmed writes exit 0. An error exits 1.

`--receipt ./receipt.json` also saves the result to a **new** file. The parent directory must exist. A receipt-file failure leaves the confirmed outcome and reference on stdout with `RECEIPT_OUTPUT_FAILED`. If stdout fails, the CLI writes the recoverable result as the last JSON line on stderr and exits 1. Saving a receipt never repeats the remote operation.

The [synthetic examples](fixtures/sync-result-v1/) include the manuscript and cover used by the CLI tests. Each expected response is checked against a loopback WeChat API with an isolated account and cache.

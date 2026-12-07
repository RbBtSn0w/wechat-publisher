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

## Stable draft binding

Pass `--content-id` to use the same article identity across filenames, titles, and Agent conversations. When continuing a [handoff brief](handoff-v1.md), use its `contentId`. Select the target account and get the creator's permission before a remote write. An independent `sync` without binding options keeps its existing behavior.

```sh
# Inspect the local version and, optionally, save a new HTML preview.
wechat-pub sync article.md --content-id story-1 --dry-run --preview-output story-1.html

# Choose exactly one first binding route.
wechat-pub sync article.md --content-id story-1 --create-draft
wechat-pub sync article.md --content-id story-1 --bind-draft exact-media-id --draft-index 0

# After approval, use the revision from the binding receipt.
wechat-pub sync renamed.md --content-id story-1 --expected-revision RECEIPT_REVISION
```

Binding options emit a structured receipt. Creating a new draft is explicit, even when another draft has the same title. Adopting an existing slot only reads the selected account and writes local state. Adoption identifies the article but leaves its confirmed local version unknown. A bound update uses the stored media ID and zero-based index. The CLI checks that the last observed article is still at that index before uploading assets and again immediately before the draft write. Updates prompt for confirmation unless the caller supplies `--force` after obtaining authorization.

The optional `binding` result identifies the content, local revision, bound slot, and versions. `version` includes the Markdown bytes, rendered body and metadata, and fingerprints of the prepared inline media and cover. The input path is excluded. Store the version beside `binding.preview` and compare it with a fresh dry run to detect stale previews; compare it with `confirmedVersion` to detect a newer local draft version. A dry run verifies local inputs without contacting WeChat. It cannot establish whether someone edited or removed the remote draft. The optional UTF-8 preview inlines verified body media and includes an artifact SHA-256. Use a new output for each version. After interruption or a receipt delivery failure, repeat the same version and output in the original binding directory to verify and recover the recorded preview. For independent preview with no account configuration, use `wechat-pub export`.

| Diagnostic or state | Recovery |
| --- | --- |
| `BINDING_NOT_FOUND` | Choose explicit creation or adopt a known draft and index. |
| `BINDING_ACCOUNT_MISMATCH` | Return to the bound account and endpoint or choose a different content ID. |
| `BOUND_DRAFT_MISSING`, `BOUND_DRAFT_CHANGED` or `BOUND_SLOT_IN_USE` | Inspect the target account. To correct the binding, choose the exact slot and use the current `--expected-revision`. |
| `BINDING_REVISION_CONFLICT` | Read the current revision via dry run. Review which manuscript version is intended before retrying. |
| `BINDING_WRITE_PENDING` | Use --reconcile with the current revision and the submitted version to verify the draft. Older records without a submitted fingerprint need manual adoption. |

Bindings live in `${XDG_STATE_HOME:-$HOME/.local/state}/wechat-publisher/draft-bindings` unless `--binding-dir` is supplied. Keep using the same directory across sessions and back it up. It stores identifiers, fingerprints, and pending state. It contains neither the credentials nor the manuscript. The directory is intended for one local filesystem shared by participating CLI processes. A store lock serializes mutations, and a stale expected revision cannot overwrite later state. If a crashed process leaves `.lock`, first confirm every process using this directory has stopped, then remove the empty lock directory and inspect any pending operation. Do not erase the ledger or replay a pending write. If no slot can be confirmed, keep the pending record for investigation.

WeChat supplies no compare-and-swap for draft slots. Avoid simultaneous edits in the Draft Box or from a client outside this binding store. If the write response or subsequent readback cannot establish the updated article, the binding stays pending. The CLI cannot complete that write again without explicit reconciliation.

## Recover an interrupted sync

Read the current local revision and block reason with `sync --content-id ID --dry-run`, using the original binding directory. Recover a known draft with the same manuscript version:

```sh
wechat-pub sync article.md --content-id story-1 --expected-revision RECEIPT_REVISION --reconcile
```

For a lost creation response with no media ID, inspect the Draft Box and pass its exact media ID plus `--draft-index 0` with `--reconcile`. The CLI compares the selected article with the recorded submitted payload. It never selects by title. A mismatch leaves the attempt pending. Older pending records without a payload fingerprint still require explicit manual adoption. Recovery of an already confirmed draft also works after a receipt file collision.

A successful reconciliation returns `validated` with `DRAFT_RECOVERED` or `DRAFT_RECONFIRMED`. Read the verified slot and version from `binding`. The `draft` field remains reserved for a write confirmed in the current invocation.

An uncertain asset upload remains pending for inspection. The CLI cannot replay it or clear it as part of draft reconciliation. Use the account and stage from the receipt to inspect what happened before deciding how to proceed.

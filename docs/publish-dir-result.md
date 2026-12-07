# Directory and batch draft receipts

```sh
wechat-pub publish-dir ./drafts/first --dry-run --json
wechat-pub publish-dir ./drafts --all --json --receipt ./batch-run.json
```

The first command validates one draft directory locally. The second is a live write using the configured account. The JSON and file options use the same discovery, authorization, preflight, uploads and draft creation path as the human CLI. Every selected payload passes preflight before the first remote call.

The [version 1 schema](publish-dir-result-v1.schema.json) returns an ordered `items` array for both forms. Each item includes the account AppID, directory, absolute payload path and SHA-256 of the exact JSON bytes used for this run. An unreadable or ambiguous payload has a null digest and its directory as the source path. After the item's preflight, `source.resources` lists its referenced local files relative to the directory with SHA-256 digests. A changed resource stops that item before changed bytes can be uploaded. A null resources list means that preflight did not finish for the item.

| Item status | What the Agent can rely on |
| --- | --- |
| `validated` | Dry-run completed for this directory. |
| `created` | WeChat acknowledged the draft and returned a media ID for its full article group. Index 0 identifies the first article. |
| `preflight_failed` | Local validation failed before the batch could begin remote writes. |
| `rejected` | The remote endpoint returned an explicit rejection. Inspect the recorded stage. |
| `uncertain` | A dispatched write lost its acknowledgement. Inspect that account's draft box or materials before retrying. |
| `failed` | Lookup or preparation failed. Inspect the stage and any earlier asset uploads. |
| `unattempted` | No draft creation was dispatched for this item. An interruption during asset handling can still require checking uploaded materials. |

Known local validation failures include the affected payload field or a safe correction. Article preflight findings identify the article and include a line when available. Warnings remain attached to otherwise successful items. Raw parser and transport errors are excluded from the receipt.

A completed write batch has status `completed`. A dry-run uses `validated`. Confirmed items followed by a failure or interruption produce `partial`. A first uncertain write produces `uncertain`. A stop before confirmation can produce `interrupted` or `failed`. Inspect each item to determine the next action. The CLI exits 1 for incomplete work or receipt delivery errors.

In machine mode, SIGINT and SIGTERM stop new writes. The CLI waits for an already dispatched call to return or reach its configured timeout, records its outcome, then emits the receipt. A hard kill cannot return an in-process receipt. Cross-session reconciliation is tracked in [#46](https://github.com/RbBtSn0w/wechat-publisher/issues/46).

The optional receipt path must be new. Choose a location outside the batch or below its discovery depth for a JSON receipt. The CLI refuses a new JSON that would make the root or a direct child enter or leave the next batch. This includes immediate children reached through directory symlinks. If the file or stdout fails, the [single-draft delivery rules](sync-result.md) preserve the outcomes. Saving the receipt never replays the batch.

The [synthetic input and results](fixtures/publish-dir-result-v1/) cover a single directory, full batch, dry run, local preflight failure, explicit rejection, unknown write, interruption and output failure. The test endpoint runs on loopback.

## Resume a directory batch

```sh
wechat-pub publish-dir ./drafts --all --checkpoint ./draft-run
wechat-pub publish-dir ./drafts --all --checkpoint ./draft-run --resume
```

Keep the checkpoint outside the draft inputs. Before resuming, the CLI checks the original account and endpoint, directory order, JSON and media bytes, and preflight options. Confirmed drafts are retained and skipped. A pending write stops resumption for inspection. A killed process can leave an empty `.lock` directory. Confirm that no process is using the checkpoint before removing this lock.

If the inputs fail validation or the checkpoint cannot be verified, the receipt reports the failure with an empty `items` array. The original checkpoint remains available for inspection. On macOS and Linux, the CLI syncs the checkpoint file and directory before dispatch. Windows retains atomic checkpoint replacement, with no equivalent directory sync through Node.

If WeChat acknowledged the preceding asset uploads but the resolved content fails local validation, the checkpoint records `failed` with `correct_input`. Keep that checkpoint as evidence, correct the affected input, and start a new checkpoint with only the drafts that have not been created.

For an uncertain draft, inspect the Draft Box and choose an exact media ID. Verification reads the selected draft and compares the ordered articles with the recorded submission. It performs no remote writes. When it confirms the match, resume to proceed with any remaining directories.

```sh
wechat-pub publish-dir ./drafts --all --checkpoint ./draft-run --reconcile-item draft-2 --media-id EXACT_MEDIA_ID
```

If the account, index order, or payload does not match, the item stays pending. An uncertain media upload requires separate inspection before further writes. A verified item appears as `created` in the receipt. The overall batch can still be `partial` with exit code 1 when other items remain.

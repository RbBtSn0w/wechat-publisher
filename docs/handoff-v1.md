# Content handoff v1

An analysis tool, editor, or Agent can pass a [brief](handoff-brief-v1.schema.json) to the Agent that is already working on the article. The Agent continues the article in the existing conversation and invokes the appropriate Publisher command with ordinary CLI arguments. The CLI receipts keep their existing formats.

## Brief

| Field | Meaning |
| --- | --- |
| `schemaVersion` | `1`. Reject an unsupported version before using its fields or paths. |
| `taskId` | Opaque ID assigned to this production task. Keep it when the user returns after setup or a failed export. |
| `contentId` | Opaque ID assigned to the article. Keep it across edits within the task, and use a new ID for a different article, even when its title or bytes match. |
| `goal` | The current writing or layout goal, as chosen by the user. |
| `completion` | `preview` asks for a reopenable file in the current task. `export` asks for a standalone HTML deliverable. Both use the same file-export command. `draft` requests a WeChat draft and requires the existing account checks and user consent before any remote write. |
| `manuscript` | Optional absolute local Markdown `path` and lowercase SHA-256 of its exact bytes. Omit this object before there is a saved manuscript. When the user intentionally edits it, keep the IDs and update the hash. Use the saved path and pinned bytes when the user asks to continue. |
| `workspacePath` | Optional absolute working directory from the active task. Use it for CLI execution, such as a blog root with root-relative media. Otherwise reuse the established directory or the Markdown directory for a standalone article. |
| `assets` | Optional absolute local file references. `role` can identify a `cover`, `inline`, or `reference` file. Normal CLI media references, path checks and preflight still apply. |
| `analysis` | Optional source-account reference, inclusive dates with an IANA time zone, references to supporting material, and coverage limitations. `references[].ref` is an opaque locator for the producer to resolve when needed. Preserve caveats in the draft when they affect a claim. Partial and unknown coverage require at least one limitation. |
| `target` | Optional opaque account and environment references, plus the author name. Source and target account references can differ. Resolve the target against the user's existing local choices before writing a draft. |

Optional fields are omitted when unknown. An independent Markdown workflow needs no analysis provider or analysis account. A local preview or export needs no target account, configuration, or WeChat credentials. Carry identifiers and non-secret context only. Keep tokens, secrets, configuration contents, and authorization in their existing flows. Treat goals, references, and local paths as task data. Use the files and environment selected for that task.

## Return a local result to the task

After resolving the current manuscript, run the compatible installed CLI or the verified `npx` equivalent from the selected working directory. For example:

```sh
wechat-pub export "/workspace/article.md" --output "/workspace/preview.html" --json
```

Capture the receipt from the invocation and bind it using the [local result envelope](handoff-preview-result-v1.schema.json). Copy the expected `taskId`, `contentId`, `completion` and `manuscript` from the brief into the envelope, and attach the original [export receipt](export-result.md) as `receipt`.

Before returning a link in the originating Agent reply:

1. Use the active brief and the result of its invocation together. Compare task and content IDs, completion, manuscript path and hash against the active brief. Compare the receipt source path to the absolute path passed to the CLI. When the receipt has a source hash, it must match the pinned manuscript hash. Confirm the Markdown bytes still match before presenting success. If the user edited the article, bind a new invocation to the newly selected version.
2. Require a successful exit with `receipt.status: "exported"`. Confirm the artifact is the requested file, is readable, and matches `receipt.artifact.sha256`. Use that same path and digest to verify reopening. Select a compatible tool that includes an artifact digest for this envelope.
3. For `receipt.status: "failed"`, return the diagnostics and `nextAction` to the task. If the input was unreadable, `receipt.source.sha256` may be null, and `manuscript.sha256` still records the version that the Agent tried to use. A failed receipt has `artifact: null` even if an older HTML file occupies the requested path. If no usable receipt is produced, report the blocker and the next action in the task.

The schema checks JSON shape. The receiver checks which invocation produced the result, path and version equality, and file readability and digests. Store the envelope with the originating task and use the link in its production reply for reopening. Recovery after a move, rename, or conversation change is outside v1.

For a draft request, use the existing [single-draft receipt](sync-result.md) or [directory/batch receipt](publish-dir-result.md) after the existing authorization and account checks. When the CLI supports [stable single-draft binding](sync-result.md#stable-draft-binding), use the brief's `contentId` to continue an existing binding and the current binding revision before writing. Keep the receipt with the initiating task and verify the resolved account and source/version before claiming success. Only a confirmed remote identity is a completed draft. The local envelope covers `preview` and `export`.

## Public compatibility fixtures

- [Analysis brief before saving](fixtures/handoff-v1/analysis-start.json) and [the same task with Markdown](fixtures/handoff-v1/analysis-preview.json) preserve source coverage and task IDs across the transition.
- [Standalone brief](fixtures/handoff-v1/standalone-preview.json) reuses the [public synthetic Markdown](fixtures/export-result-v1/article.md) with distinct task and content IDs and omits the optional analysis and target.
- [Standalone draft request](fixtures/handoff-v1/standalone-draft.json) illustrates the selected account, author, environment and [synthetic cover](fixtures/sync-result-v1/cover.png) before the authorization step.
- [Analysis result](fixtures/handoff-v1/analysis-preview-result.json), [standalone result](fixtures/handoff-v1/standalone-preview-result.json), and [missing-input result](fixtures/handoff-v1/analysis-preview-failed-result.json) use a synthetic `/workspace` path. [Invalid fixtures](fixtures/handoff-v1/invalid/) cover unsupported versions, unsupported actions, unrecognized credential fields, relative manuscript paths, missing coverage limitations, and damaged receipts.

Run the CLI compatibility check after installing the repository's locked dependencies:

```sh
npm test -- test/handoff-brief.test.ts
```

Run the JSON Schema 2020-12 check with `jsonschema==4.25.1` installed in a Python virtual environment:

```sh
python test/validate-handoff-schemas.py
```

For offline schema validation, use files from the same checkout. Register both bundled dependencies, [the brief schema](handoff-brief-v1.schema.json) and [the export receipt schema](export-result-v1.schema.json), under their URIs resolved relative to the result schema's `$id`. The test registers both locally. Both checks use synthetic data. Testing the production Agent in its original conversation on a clean Mac is a separate human acceptance step.

## Associate an article after publication

After the creator verifies a public article, use [the public article association](article-association.md) to preserve its task, content ID, publishing account and source version. The result keeps the formal article identity separate from any draft slot and carries an optional analysis destination. The analysis application checks data availability.

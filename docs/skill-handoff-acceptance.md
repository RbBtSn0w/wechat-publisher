# Markdown Skill handoff acceptance

Use the [v1 handoff fixtures](fixtures/handoff-v1/) and the [synthetic Markdown](fixtures/export-result-v1/article.md). The fixtures use `/workspace` as a placeholder. The test maps those values to an isolated working directory, writes the public Markdown there, and records the path and exact SHA-256 in the brief. It uses the same brief and manuscript paths on retry.

## Follow the task

1. Start with the [analysis brief](fixtures/handoff-v1/analysis-start.json) or the [standalone brief](fixtures/handoff-v1/standalone-preview.json). Continue the same writing task, keeping its identity. In the analysis example retain the saved-reader observation and the limitation that share counts were unavailable. Save the Markdown and attach the saved version to the brief. The standalone example omits source and target context.
2. Invoke the installed Skill's `scripts/preview-handoff.sh` with the local brief and a separate HTML path. For a compatible CLI the result is the [v1 preview result](handoff-preview-result-v1.schema.json). In a real Agent reply keep the verified HTML link with the task. Reopen using the same path and compare its hash with the receipt.
3. If setup interrupts the attempt, keep using the saved manuscript and existing brief. The next user turn can approve the required setup or ask to continue. When an export attempt fails, return its recovery action and keep the existing draft. A previous HTML file may remain, and a failed result has `artifact: null`.

## Reproduce the engineering checks

```sh
npm test -- test/skill-preview-handoff.test.ts
```

| Scenario | What the check proves |
| --- | --- |
| Compatible local CLI | Real CLI exports the saved Markdown and a project-root asset, retaining the task IDs and the original bytes. The HTML is readable and matches the receipt digest on two reads. |
| Standalone brief, CLI missing, or setup declined | The no-approval attempt leaves the original files in place and never invokes npm. After simulated approval, the same task uses the stable version selected by npx. |
| Node.js missing in the Agent shell | The launcher returns the runtime recovery action and leaves the brief and original intact. |
| Terminal and Agent environments differ | The synthetic terminal can run Node while the Agent attempt cannot. After the Agent sees the same runtime, the unchanged brief exports successfully. |
| npm retrieval failure or outdated stable CLI | The early blocker returns a retry or archive action. The archive route rejects an incorrect digest before invoking npx. The tests substitute npx and run the real CLI after the simulated package resolution. |
| Tool launch failure or timeout | A permission error, failed npm probe, or stuck export returns its recovery action. A timed-out export cannot return an earlier artifact. |
| Export or receipt validation failure | A missing asset fails with a bound diagnostic and no artifact. An old HTML file remains intact. A mismatched source, an altered manuscript, or an unverified output cannot produce a preview link. |
| Draft request | Local preview dispatch stops before running a draft command. The existing draft dry-run reuses a synthetic configured account and author without a remote write. |

The scripted scenarios reuse the same inputs across attempts. They require zero repeated goals, pasted drafts, or manual file moves. The shell and npm substitutions model setup decisions, and the real CLI covers local rendering. They do not exercise a production Agent conversation, interaction with the WeChat editor, or a real draft write. Record actual repetition, elapsed time, blockers, and opening the same reply twice during the [human clean-Mac acceptance](https://github.com/Snowpandora/fubiao/issues/82).

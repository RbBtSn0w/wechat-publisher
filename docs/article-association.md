# Associate a public article with its content task

`link-article` records a public article selected and verified by the creator. It reads a [handoff v1 brief](handoff-v1.md), verifies its exact Markdown SHA-256, and saves a local association. Its [v1 result schema](article-association-v1.schema.json) can be consumed by an analysis tool without reading Publisher's private ledger.

First open the article in the browser. Confirm its publishing account, article position, and correspondence to the saved manuscript. Resolve shortened `/s/SLUG` links to the full article URL. Use the public AppID of the publishing account. The URL's `__biz` identifies the public account in the link. The creator confirms that it belongs to the selected AppID.

```sh
wechat-pub link-article ./brief.json \
  --account-id wx_PUBLIC_APP_ID \
  --article-url 'https://mp.weixin.qq.com/s?__biz=ACCOUNT_BIZ&mid=ARTICLE_MID&idx=1&sn=ARTICLE_SIGNATURE' \
  --confirm
```

The command requires no AppSecret, WeChat write permission, analysis product, or network connection. It outputs one JSON receipt on stdout. Redirect it to a new file when handing it to another application. The association stores `verification: "user_confirmed"`. The command validates the URL shape and identity fields, while verification of the live article remains the creator's explicit action.

## Identity and versions

- Keep the brief's `taskId` and `contentId` across title and filename changes. `source.sha256` identifies the exact Markdown version the creator checked. The command rejects bytes that differ from the brief.
- A public article identity consists of the decoded `__biz`, exact decimal `mid`, and one-based URL `idx`. The canonical HTTPS URL also retains `sn`. Tracking parameters and fragments are removed. Neither title nor draft `media_id` identifies the public article.
- When an existing stable binding is relevant, pass `--draft-receipt ./confirmed-sync.json`. The command requires its account, content ID, manuscript digest and confirmed binding version to match. It saves the draft media ID and zero-based slot in a separate `draft` object. A pending or stale binding cannot supply this reference. Without a draft receipt, `draft` is null.
- The record does not make an observation about publication time, view counts, or whether performance data has been collected. `analysis.dataStatus` stays `unknown`.

The public envelope uses the Markdown digest for the published source version. Its optional `draft.bindingVersion` is Publisher's broader rendering/media fingerprint. Consumers should preserve both fields with their stated meanings.

## Continue with an analysis destination

Pass an optional HTTPS URL with `--analysis-destination https://your-analysis.example/articles`. The receipt returns that destination together with the exact public article identity and `nextAction: "open_analysis_destination"`. The analysis application receives or imports the record through its own supported interface and checks whether data is available. The command does not probe the destination or assert that it accepts an automatic import. A configured destination can still be unavailable, and data availability stays unknown until the analysis application supplies evidence.

With no analysis destination, the receipt returns `nextAction: "review_article"`. Independent export, clipboard and draft workflows remain usable.

## Repeat or correct an association

An identical repeat returns the saved receipt and revision. Each publishing account and content ID has one current record. The same public article position cannot be attached to a second content ID within that account. Different positions and publishing accounts are kept distinct.

For a correction, inspect the current record, verify the intended live article again, and pass its `revision` using `--expected-revision`. Apply this to a corrected URL, task, manuscript version, draft reference, or analysis destination. A mismatched revision blocks the update. The superseded record remains in the local history. The command never edits the manuscript or issues a WeChat write.

Associations are stored in `${XDG_STATE_HOME:-$HOME/.local/state}/wechat-publisher/article-associations`, or the explicit `--association-dir`. Preserve this directory between sessions. It contains a versioned `articles.json` and uses the shared state lock and durable replacement logic. A damaged ledger or unsupported format blocks further changes. If an interrupted process leaves `.lock`, inspect the running processes before removing the empty lock directory.

## Public synthetic example and validation

[The linked receipt](fixtures/article-association-v1/linked.json) shows task → published article → optional analysis destination. Its account, link, manuscript and IDs are synthetic. It records no real publication or observed performance. The CLI tests cover repeated invocations, explicit corrections, stale revisions, same titles, multiple accounts, article positions, wrong manuscript versions, pending draft receipts and malformed links.

```sh
npm test -- test/article-association.test.ts
```

The clean Mac Fubiao → Agent → preview acceptance remains a human check in Fubiao #82. A creator must verify a real public article before claiming the public association has been accepted on a live account.

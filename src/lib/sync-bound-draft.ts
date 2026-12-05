import { createHash, randomUUID } from 'node:crypto';
import path from 'node:path';
import { WeChatAPIClient } from './api-client';
import { bindingHash, contentIdPattern, draftAccountScope, DraftBinding, DraftBindingError, DraftBindingStore } from './draft-binding-store';
import { confirmedDraft, DraftOutcome, DraftStage, draftOutcome, validatedDraft, writeNewFile } from './draft-receipt';
import { executePreparedPost, PreparedPost, snapshotPreparedAssets } from './processor';
import { readPortableImage } from './media';
import { replaceImagePaths } from './parser';
import { standalonePreviewHtml } from './preview-html';
import { Uploader } from './uploader';
import { responseObject, UnknownWriteOutcomeError, WeChatHttpRejectedError, WeChatRejectedError } from './write-outcome';

export interface DraftBindingOptions {
  contentId?: string;
  bindingDir?: string;
  createDraft?: boolean;
  bindDraft?: string;
  draftIndex?: string;
  expectedRevision?: string;
  previewOutput?: string;
  dryRun?: boolean;
  force?: boolean;
}

export interface DraftBindingReceipt {
  contentId: string;
  revision: string | null;
  mediaId: string | null;
  index: number | null;
  version: string;
  confirmedVersion: string | null;
  state: 'unbound' | 'unverified' | 'current' | 'stale' | 'write_pending';
  preview?: { path: string; sha256: string };
}

export function usesBinding(options: DraftBindingOptions) {
  return [options.contentId, options.bindingDir, options.createDraft, options.bindDraft,
    options.draftIndex, options.expectedRevision, options.previewOutput].some(value => value !== undefined);
}

function localVersion(sourceHash: string, prepared: PreparedPost) {
  const { title, author, digest, wechatThumbMediaId, articleType } = prepared.result.post;
  return bindingHash([1, sourceHash, title, author, digest, articleType, wechatThumbMediaId,
    prepared.htmlTemplate, prepared.images.map(image => image.fingerprint), prepared.cover?.fingerprint]);
}

async function draftPreview(destination: string, prepared: PreparedPost) {
  const bytes = await snapshotPreparedAssets(prepared);
  const replacements: Record<string, string> = {};
  for (const image of prepared.images) {
    replacements[image.token!] = await readPortableImage(image.localPath, bytes.get(image)!);
  }
  const body = replaceImagePaths(prepared.htmlTemplate, replacements, { markdownInline: false });
  const html = standalonePreviewHtml(body);
  const output = path.resolve(destination);
  writeNewFile(output, html);
  return { path: output, sha256: createHash('sha256').update(html).digest('hex') };
}

function articleVersion(value: unknown) {
  const article = responseObject(value);
  if (!article || typeof article.title !== 'string' || typeof article.content !== 'string') return null;
  const fields = ['title', 'content', 'author', 'digest', 'thumb_media_id', 'article_type', 'content_source_url',
    'need_open_comment', 'only_fans_can_comment'];
  const version = fields.map(field => article[field]);
  const images = responseObject(article.image_info)?.image_list;
  if (Array.isArray(images)) {
    version.push(images.map(image => {
      const resource = responseObject(image);
      return typeof resource?.image_media_id === 'string' && resource.image_media_id
        ? ['id', resource.image_media_id] : ['url', resource?.image_url ?? null];
    }));
  }
  return bindingHash(version);
}

function submittedArticleVersion(article: Record<string, unknown>, compareDigest: boolean) {
  const commentFlag = (value: unknown) => {
    if (value === undefined || value === null || value === '0') return 0;
    return value === '1' ? 1 : value;
  };
  // Compare the submitted fields only. WeChat can omit empty optional values
  // and the default news type, or encode comment flags as numeric strings.
  // A blank submitted digest delegates its value to the platform.
  return bindingHash([
    article.title, article.content, article.author ?? '', compareDigest ? article.digest ?? '' : null,
    article.thumb_media_id ?? '', article.article_type ?? 'news',
    commentFlag(article.need_open_comment), commentFlag(article.only_fans_can_comment),
  ]);
}

async function inspectSlot(client: WeChatAPIClient, slot: NonNullable<DraftBinding['slot']>, expected?: string | null) {
  const drafts = (await client.getAllDrafts()).filter(draft => draft?.media_id === slot.mediaId);
  const articles: unknown = drafts[0]?.content?.news_item;
  if (drafts.length !== 1 || !Array.isArray(articles)) {
    throw new DraftBindingError('BOUND_DRAFT_MISSING', 'Check the draft in the configured account and explicitly select an existing slot.', 'inspect_remote_draft');
  }
  const versions = articles.map(articleVersion);
  const observed = versions[slot.index];
  if (!observed || versions.filter(version => version === observed).length !== 1 || (expected && observed !== expected)) {
    throw new DraftBindingError('BOUND_DRAFT_CHANGED', 'The selected article moved, changed, or cannot be distinguished. Inspect the draft and explicitly rebind its slot.', 'inspect_remote_draft');
  }
  return { observed, article: responseObject(articles[slot.index])! };
}

function assertSlotAvailable(entries: DraftBinding[], binding: DraftBinding) {
  const slot = binding.slot!;
  if (entries.some(entry => entry.contentId !== binding.contentId && entry.scope === binding.scope
    && entry.slot?.mediaId === slot.mediaId && entry.slot.index === slot.index)) {
    throw new DraftBindingError('BOUND_SLOT_IN_USE', 'Choose a slot that is not bound to another content ID.');
  }
}

export async function syncBoundDraft(options: DraftBindingOptions, prepared: PreparedPost, sourceHash: string,
  setStage: (stage: DraftStage) => void, setBinding: (receipt: DraftBindingReceipt) => void,
  confirmUpdates: (message: string) => Promise<boolean>): Promise<DraftOutcome> {
  const { contentId, expectedRevision } = options;
  const index = options.draftIndex === undefined || !/^\d+$/.test(options.draftIndex) ? -1 : Number(options.draftIndex);
  if (!contentId || !contentIdPattern.test(contentId) || (options.bindDraft && (!Number.isSafeInteger(index) || index < 0))
    || (!options.bindDraft && options.draftIndex !== undefined) || (options.bindDraft && options.createDraft)
    || (options.dryRun && (options.bindDraft || options.createDraft)) || (options.previewOutput !== undefined && !options.dryRun)) {
    throw new DraftBindingError('INVALID_BINDING_OPTIONS', 'Supply a valid content ID. To bind an existing draft, supply its media ID and zero-based index. Use creation and dry run separately.');
  }
  if (!prepared.config.appId) throw new DraftBindingError('BINDING_ACCOUNT_REQUIRED', 'Configure the AppID belonging to the draft.', 'check_account');
  const version = localVersion(sourceHash, prepared);
  const scope = draftAccountScope(prepared.config);
  const store = new DraftBindingStore(options.bindingDir);
  const project = (binding: DraftBinding | undefined, preview?: DraftBindingReceipt['preview']) => {
    setBinding({
      contentId, version, revision: binding?.revision ?? null,
      mediaId: binding?.slot?.mediaId ?? null, index: binding?.slot?.index ?? null,
      confirmedVersion: binding?.confirmedVersion ?? null,
      state: !binding ? 'unbound' : binding.pendingVersion ? 'write_pending' : !binding.confirmedVersion ? 'unverified'
        : binding.confirmedVersion === version ? 'current' : 'stale',
      ...(preview && { preview }),
    });
  };
  const find = (entries: DraftBinding[]) => {
    const entry = entries.find(item => item.contentId === contentId);
    if (entry && entry.scope !== scope) {
      throw new DraftBindingError('BINDING_ACCOUNT_MISMATCH', 'Switch back to the bound account and endpoint or use a different content ID.', 'check_account');
    }
    project(entry);
    return entry;
  };
  if (options.dryRun) {
    const existing = find(store.read());
    if (options.previewOutput) {
      try { project(existing, await draftPreview(options.previewOutput, prepared)); }
      catch {
        throw new DraftBindingError('BINDING_PREVIEW_FAILED', 'Check the prepared media and choose a new preview filename in a writable directory.');
      }
    }
    return validatedDraft();
  }
  setStage('lookup');
  return store.exclusive(async (entries, save) => {
    const existing = find(entries);
    if (existing?.pendingVersion && !options.bindDraft) {
      throw new DraftBindingError('BINDING_WRITE_PENDING', 'Verify the earlier result in the Draft Box before explicitly rebinding the correct slot.', 'inspect_remote_draft');
    }
    if (existing ? existing.revision !== expectedRevision : expectedRevision !== undefined) {
      throw new DraftBindingError('BINDING_REVISION_CONFLICT', 'Read the current binding with --dry-run and review the draft before retrying.');
    }
    if (existing && options.createDraft) {
      throw new DraftBindingError('BINDING_ALREADY_EXISTS', 'Sync the existing binding or explicitly select a replacement slot.');
    }
    if (!existing && !options.bindDraft && !options.createDraft) {
      throw new DraftBindingError('BINDING_NOT_FOUND', 'Choose --create-draft for a new draft, or --bind-draft and --draft-index for a known existing article.');
    }
    const client = new WeChatAPIClient(prepared.config);
    if (options.bindDraft) {
      const slot = { mediaId: options.bindDraft, index };
      const { observed } = await inspectSlot(client, slot);
      const binding = { contentId, scope, revision: randomUUID(), slot, remoteVersion: observed, confirmedVersion: null, pendingVersion: null };
      assertSlotAvailable(entries, binding);
      save(binding, contentId);
      project(binding);
      return draftOutcome('validated', 'lookup', 'review_draft', 'DRAFT_BOUND', 'The selected article is bound; its local version has not been written.');
    }
    const target = existing?.slot;
    if (target && existing) {
      assertSlotAvailable(entries, existing);
      await inspectSlot(client, target, existing?.remoteVersion);
      if (existing?.confirmedVersion === version) {
        return draftOutcome('validated', 'lookup', 'review_draft', 'DRAFT_ALREADY_CURRENT', 'The bound draft still matches this local version.');
      }
      if (!options.force && !await confirmUpdates(`Update bound draft ${target.mediaId} at index ${target.index}? (y/N) `)) {
        return draftOutcome('cancelled', 'lookup', 'keep_existing', 'USER_CANCELLED', 'The existing draft was kept.');
      }
    }
    setStage('assets');
    const { post } = await executePreparedPost(prepared, new Uploader(client));
    const article = {
      title: post.title, author: post.author, digest: post.digest, content: post.contentHtml,
      thumb_media_id: post.wechatThumbMediaId, article_type: post.articleType,
      need_open_comment: 0, only_fans_can_comment: 0,
    };
    // Validate the remote anchor again immediately before the draft write.
    setStage('lookup');
    if (target) await inspectSlot(client, target, existing?.remoteVersion);
    let pending: DraftBinding = {
      contentId, scope, revision: existing?.revision ?? randomUUID(),
      slot: target ?? null, remoteVersion: existing?.remoteVersion ?? null,
      confirmedVersion: existing?.confirmedVersion ?? null, pendingVersion: version,
    };
    let dispatched = false;
    const recordDispatch = () => {
      save(pending, contentId);
      project(pending);
      setStage('draft');
      dispatched = true;
    };
    let writeConfirmed = false;
    try {
      let slot;
      if (target) {
        await client.updateDraft(target.mediaId, target.index, article, recordDispatch);
        slot = target;
      } else {
        slot = { mediaId: await client.addDraft([article], recordDispatch), index: 0 };
      }
      writeConfirmed = true;
      pending = { ...pending, slot };
      assertSlotAvailable(entries, pending);
      if (!target) {
        save(pending, contentId);
        project(pending);
      }
      const { observed, article: readBack } = await inspectSlot(client, slot);
      const compareDigest = article.digest.trim().length > 0;
      if (submittedArticleVersion(readBack, compareDigest) !== submittedArticleVersion(article, compareDigest)) {
        throw new Error('The confirmed slot did not return the submitted article.');
      }
      const confirmed = { ...pending, revision: randomUUID(), pendingVersion: null, confirmedVersion: version, remoteVersion: observed };
      save(confirmed, contentId);
      project(confirmed);
      return confirmedDraft(slot.mediaId, slot.index, Boolean(target));
    } catch (error) {
      if (!dispatched) throw error;
      if (!writeConfirmed && (error instanceof WeChatRejectedError || error instanceof WeChatHttpRejectedError)) {
        save(existing ?? null, contentId);
        project(existing);
        throw error;
      }
      throw new UnknownWriteOutcomeError('Bound draft write');
    }
  });
}

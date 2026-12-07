import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { AppConfig } from '../types';
import { DraftOutcome, writeNewFile } from './draft-receipt';
import { responseObject } from './write-outcome';
import { replaceStateFile, withStateLock } from './local-state';

export const contentIdPattern = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const hashPattern = /^[a-f0-9]{64}$/;
const revisionPattern = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;

export function bindingHash(value: unknown) {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex');
}

export function draftAccountScope(config: AppConfig) {
  const url = new URL(config.baseUrl || 'https://api.weixin.qq.com');
  return bindingHash([config.appId, url.origin, url.pathname.replace(/\/+$/, ''), url.search]);
}

export interface DraftBinding {
  contentId: string;
  scope: string;
  revision: string;
  slot: { mediaId: string; index: number } | null;
  remoteVersion: string | null;
  confirmedVersion: string | null;
  pendingVersion: string | null;
  pendingStage?: 'assets' | 'draft';
  submittedVersion?: string;
  compareDigest?: boolean;
}

export class DraftBindingError extends Error {
  constructor(readonly code: string, message: string, readonly nextAction: DraftOutcome['nextAction'] = 'correct_input') {
    super(message);
  }
}

function isBinding(value: unknown): value is DraftBinding {
  const entry = responseObject(value);
  if (!entry || typeof entry.contentId !== 'string' || !contentIdPattern.test(entry.contentId)
    || typeof entry.scope !== 'string' || !hashPattern.test(entry.scope)
    || typeof entry.revision !== 'string' || !revisionPattern.test(entry.revision)) return false;
  for (const field of ['remoteVersion', 'confirmedVersion', 'pendingVersion']) {
    if (entry[field] !== null && (typeof entry[field] !== 'string' || !hashPattern.test(entry[field] as string))) return false;
  }
  if (entry.pendingStage !== undefined && (entry.pendingVersion === null
    || (entry.pendingStage !== 'assets' && entry.pendingStage !== 'draft'))) return false;
  if (entry.submittedVersion !== undefined && (entry.pendingStage !== 'draft'
    || typeof entry.submittedVersion !== 'string' || !hashPattern.test(entry.submittedVersion))) return false;
  if (entry.compareDigest !== undefined && (!entry.submittedVersion || typeof entry.compareDigest !== 'boolean')) return false;
  if (entry.slot === null) return entry.pendingVersion !== null && entry.remoteVersion === null && entry.confirmedVersion === null;
  const slot = responseObject(entry.slot);
  return Boolean(slot && typeof slot.mediaId === 'string' && slot.mediaId.trim()
    && typeof slot.index === 'number' && Number.isSafeInteger(slot.index) && slot.index >= 0
    && (entry.remoteVersion !== null || entry.pendingVersion !== null));
}

export class DraftBindingStore {
  private readonly directory: string;

  constructor(directory?: string) {
    this.directory = path.resolve(directory || path.join(process.env.XDG_STATE_HOME || path.join(os.homedir(), '.local', 'state'),
      'wechat-publisher', 'draft-bindings'));
  }

  private get file() { return path.join(this.directory, 'bindings.json'); }

  read(): DraftBinding[] {
    let input: string;
    try {
      input = fs.readFileSync(this.file, 'utf8');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
      throw new DraftBindingError('BINDING_STORE_UNREADABLE', 'Check access to the binding directory.');
    }
    let data;
    try { data = responseObject(JSON.parse(input)); } catch { data = null; }
    if (!data || data.schemaVersion !== 1 || !Array.isArray(data.entries) || !data.entries.every(isBinding)
      || new Set(data.entries.map(entry => entry.contentId)).size !== data.entries.length) {
      throw new DraftBindingError('BINDING_STORE_INVALID', 'Preserve the binding store and inspect its format before continuing.');
    }
    return data.entries;
  }

  async exclusive<T>(perform: (entries: DraftBinding[], save: (entry: DraftBinding | null, contentId: string) => void) => Promise<T>): Promise<T> {
    return withStateLock(this.directory, () => new DraftBindingError(
      'BINDING_STORE_BUSY', 'Wait for the other sync process or inspect the interrupted session.'), async () => {
      let entries = this.read();
      return await perform(entries, (entry, contentId) => {
        const next = entries.filter(item => item.contentId !== contentId);
        if (entry) next.push(entry);
        replaceStateFile(this.file, { schemaVersion: 1, entries: next });
        entries = next;
      });
    });
  }

  async rememberPreview(contentId: string, scope: string, version: string,
    artifact: { path: string; sha256: string }, html: string) {
    await withStateLock(this.directory, () => new DraftBindingError(
      'BINDING_STORE_BUSY', 'Wait for the other sync process or inspect the interrupted session.'), async () => {
      const record = { schemaVersion: 1, contentId, scope, version, artifact };
      const file = path.join(this.directory, 'preview-' + bindingHash([contentId, artifact.path]) + '.json');
      let previous;
      try { previous = JSON.parse(fs.readFileSync(file, 'utf8')); }
      catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
      if (!previous) {
        if (previewOutputExists(artifact.path)) throw new Error('Preview path already exists.');
        replaceStateFile(file, record);
      } else if (bindingHash(previous) !== bindingHash(record)) {
        throw new Error('Preview destination belongs to a different version.');
      }
      if (previewOutputExists(artifact.path)) {
        const descriptor = fs.openSync(artifact.path, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
        try {
          const stat = fs.fstatSync(descriptor);
          if (!stat.isFile() || stat.size !== Buffer.byteLength(html)
            || createHash('sha256').update(fs.readFileSync(descriptor)).digest('hex') !== artifact.sha256) {
            throw new Error('The recorded preview was changed.');
          }
          return;
        } finally { fs.closeSync(descriptor); }
      }
      writeNewFile(artifact.path, html);
    });
  }
}

function previewOutputExists(file: string) {
  try { fs.lstatSync(file); return true; }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false;
    throw error;
  }
}

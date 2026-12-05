import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { AppConfig } from '../types';
import { DraftOutcome } from './draft-receipt';
import { responseObject } from './write-outcome';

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
    const lock = path.join(this.directory, '.lock');
    fs.mkdirSync(this.directory, { recursive: true, mode: 0o700 });
    try { fs.mkdirSync(lock, { mode: 0o700 }); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'EEXIST') {
        throw new DraftBindingError('BINDING_STORE_BUSY', 'Wait for the other sync process or inspect the interrupted session.');
      }
      throw error;
    }
    try {
      let entries = this.read();
      return await perform(entries, (entry, contentId) => {
        const next = entries.filter(item => item.contentId !== contentId);
        if (entry) next.push(entry);
        this.write(next);
        entries = next;
      });
    } finally {
      fs.rmdirSync(lock);
    }
  }

  private write(entries: DraftBinding[]) {
    const temporary = path.join(this.directory, '.bindings-' + randomUUID());
    try {
      fs.writeFileSync(temporary, JSON.stringify({ schemaVersion: 1, entries }) + '\n',
        { flag: 'wx', mode: 0o600, flush: true });
      fs.renameSync(temporary, this.file);
    } catch (error) {
      if (fs.existsSync(temporary)) fs.unlinkSync(temporary);
      throw error;
    }
  }
}

import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

function syncDirectory(directory: string) {
  // Node cannot open a directory descriptor for fsync on Windows.
  if (process.platform === 'win32') return;
  const descriptor = fs.openSync(directory, 'r');
  try { fs.fsyncSync(descriptor); }
  finally { fs.closeSync(descriptor); }
}

export async function withStateLock<T>(directory: string, busy: () => Error, perform: () => Promise<T>): Promise<T> {
  const lock = path.join(directory, '.lock');
  const created = fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
  if (created) {
    const existingParent = path.dirname(path.resolve(created));
    let parent = path.dirname(path.resolve(directory));
    for (;;) {
      syncDirectory(parent);
      if (parent === existingParent) break;
      parent = path.dirname(parent);
    }
  }
  try { fs.mkdirSync(lock, { mode: 0o700 }); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') throw busy();
    throw error;
  }
  try { return await perform(); }
  finally { fs.rmdirSync(lock); }
}

export function replaceStateFile(destination: string, value: unknown) {
  const temporary = path.join(path.dirname(destination), '.state-' + randomUUID());
  let written = false;
  try {
    const file = fs.openSync(temporary, 'wx', 0o600);
    written = true;
    try {
      fs.writeFileSync(file, JSON.stringify(value) + '\n');
      fs.fsyncSync(file);
    } finally {
      fs.closeSync(file);
    }
    fs.renameSync(temporary, destination);
    written = false;
    syncDirectory(path.dirname(destination));
  } finally {
    if (written) fs.unlinkSync(temporary);
  }
}

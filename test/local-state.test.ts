import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { expect, test, vi } from 'vitest';
import { replaceStateFile } from '../src/lib/local-state';

test.skipIf(process.platform === 'win32')('a state replacement surfaces directory sync failure after rename', () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'wechat-state-'));
  const destination = path.join(directory, 'state.json');
  const pending = { status: 'uncertain' };
  const syncError = new Error('Could not sync state directory');
  const fsync = fs.fsyncSync;
  const observed: string[] = [];
  const sync = vi.spyOn(fs, 'fsyncSync').mockImplementation(fd => {
    if (fs.fstatSync(fd).isDirectory()) {
      expect(JSON.parse(fs.readFileSync(destination, 'utf8'))).toEqual(pending);
      observed.push('directory');
      throw syncError;
    }
    expect(fs.existsSync(destination)).toBe(false);
    observed.push('file');
    fsync(fd);
  });
  try {
    expect(() => replaceStateFile(destination, pending)).toThrow(syncError);
    expect(observed).toEqual(['file', 'directory']);
    expect(fs.readdirSync(directory)).toEqual(['state.json']);
  } finally {
    sync.mockRestore();
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

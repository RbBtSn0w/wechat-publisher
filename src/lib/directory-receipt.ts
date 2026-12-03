import fs from 'node:fs';
import path from 'node:path';
import { DraftOutcome, DraftSource, DraftStage, ReceiptDiagnostic } from './draft-receipt';

type ItemOutcome = Omit<DraftOutcome, 'status' | 'nextAction'> & {
  status: DraftOutcome['status'] | 'unattempted';
  nextAction: DraftOutcome['nextAction'] | 'review_batch';
};

export interface DirectoryItem extends ItemOutcome {
  directory: string;
  account: string | null;
  source: DraftSource & { resources: { path: string; sha256: string }[] | null };
}

export interface DirectoryRun {
  items: DirectoryItem[];
  account: string | null;
  diagnostics: ReceiptDiagnostic[];
  current?: DirectoryItem;
  stage: DraftStage;
}

export function pendingDirectory(directory: string): DirectoryItem {
  return { directory, account: null, source: { path: directory, sha256: null, resources: null },
    status: 'unattempted', stage: 'preflight', draft: null, diagnostics: [], nextAction: 'review_batch' };
}

export function directoryReceipt(run: DirectoryRun, dryRun: boolean) {
  const failed = run.items.find(item => !['validated', 'created', 'unattempted'].includes(item.status));
  const completed = run.items.some(item => item.status === 'created' || item.status === 'validated');
  let status = dryRun ? 'validated' : 'completed';
  let nextAction = dryRun ? 'request_write' : 'review_drafts';
  if (failed || run.diagnostics.length) {
    const interrupted = run.diagnostics.some(issue => issue.code === 'BATCH_INTERRUPTED');
    status = completed ? 'partial' : failed?.status === 'uncertain' ? 'uncertain' : interrupted ? 'interrupted' : 'failed';
    nextAction = failed?.nextAction ?? (interrupted ? 'review_batch' : 'correct_input');
  }
  return { schemaVersion: 1, status, account: run.account, items: run.items, diagnostics: run.diagnostics, nextAction };
}

// A new JSON alongside a payload (or at the --all root) changes which drafts discovery selects on the next run.
export function receiptOutsideDraftInputs(destination: string, root: string, items: DirectoryItem[]): boolean {
  if (path.extname(destination).toLowerCase() !== '.json') return true;
  const parent = fs.realpathSync(path.dirname(path.resolve(destination)));
  return ![root, ...items.map(item => item.directory)].some(directory =>
    fs.existsSync(directory) && fs.realpathSync(directory) === parent);
}

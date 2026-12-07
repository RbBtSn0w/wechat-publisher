import fs from 'node:fs';
import path from 'node:path';
import { draftJsonNames, isDraftJsonName } from './directory-draft';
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
    const remaining = run.diagnostics.some(issue => issue.code === 'BATCH_REMAINING');
    status = completed ? 'partial' : failed?.status === 'uncertain' ? 'uncertain' : interrupted ? 'interrupted' : 'failed';
    nextAction = failed?.nextAction ?? (interrupted || remaining ? 'review_batch' : 'correct_input');
  }
  return { schemaVersion: 1, status, account: run.account, items: run.items, diagnostics: run.diagnostics, nextAction };
}

// Discovery selects a directory with exactly one JSON file. Adding the first or second changes membership.
export function receiptOutsideDraftInputs(destination: string, root: string, all: boolean): boolean {
  if (!isDraftJsonName(path.basename(destination)) || !fs.existsSync(root) || !fs.statSync(root).isDirectory()) return true;
  const batchRoot = fs.realpathSync(root);
  const parent = fs.realpathSync(path.dirname(path.resolve(destination)));
  if (!all) return parent !== batchRoot;

  const rootCount = draftJsonNames(batchRoot).length;
  if (parent === batchRoot) return rootCount > 1;
  if (rootCount === 1) return true; // --all selected the root itself and will not descend.
  const child = path.dirname(parent) === batchRoot || fs.readdirSync(batchRoot, { withFileTypes: true }).some(entry => {
    if (!entry.isSymbolicLink()) return false;
    try { return fs.realpathSync(path.join(batchRoot, entry.name)) === parent; }
    catch { return false; } // Discovery also skips dangling or inaccessible links.
  });
  return !child || draftJsonNames(parent).length > 1;
}

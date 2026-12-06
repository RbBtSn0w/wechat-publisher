import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { Writable } from 'node:stream';
import { UnknownWriteOutcomeError, WeChatHttpRejectedError, WeChatRejectedError } from './write-outcome';

export interface ReceiptDiagnostic { severity: 'info' | 'warning' | 'error'; code: string; message: string; line?: number }
export type DraftStage = 'preflight' | 'lookup' | 'assets' | 'draft';
type DraftStatus = 'validated' | 'created' | 'updated' | 'cancelled' | 'preflight_failed' | 'failed' | 'rejected' | 'uncertain';
type DraftAction = 'review_draft' | 'request_write' | 'keep_existing' | 'correct_input' | 'check_account' |
  'inspect_assets' | 'inspect_remote_draft';

export interface DraftOutcome {
  status: DraftStatus;
  stage: DraftStage;
  draft: { mediaId: string; index: number } | null;
  diagnostics: ReceiptDiagnostic[];
  nextAction: DraftAction;
}

export interface DraftSource { path: string; sha256: string | null }

export function draftOutcome(status: DraftStatus, stage: DraftStage, nextAction: DraftAction, code: string, message: string): DraftOutcome {
  const ok = ['validated', 'created', 'updated', 'cancelled'].includes(status);
  return { status, stage, draft: null, diagnostics: [{ severity: ok ? 'info' : 'error', code, message }], nextAction };
}

export function draftFailure(stage: DraftStage, error: unknown): DraftOutcome {
  if (error instanceof UnknownWriteOutcomeError) {
    return draftOutcome('uncertain', stage, stage === 'assets' ? 'inspect_assets' : 'inspect_remote_draft',
      'WRITE_RESULT_UNKNOWN', 'Verify the remote result before attempting another write.');
  }
  if (error instanceof WeChatRejectedError || error instanceof WeChatHttpRejectedError) {
    return draftOutcome('rejected', stage, stage === 'lookup' ? 'check_account' : 'correct_input',
      'WECHAT_REJECTED', error.message);
  }
  if (stage === 'preflight') return draftOutcome('preflight_failed', stage, 'correct_input',
    'PREFLIGHT_FAILED', 'Check the account configuration, source and referenced media.');
  if (stage === 'lookup') return draftOutcome('failed', stage, 'check_account',
    'LOOKUP_FAILED', 'Check account access and the existing draft list.');
  return draftOutcome('failed', stage, 'inspect_assets', 'PREPARATION_FAILED',
    'Check the prepared media and any completed uploads before continuing.');
}

export function confirmedDraft(mediaId: string, index = 0, updated = false): DraftOutcome {
  const status = updated ? 'updated' : 'created';
  const outcome = draftOutcome(status, 'draft', 'review_draft', updated ? 'DRAFT_UPDATED' : 'DRAFT_CREATED',
    updated ? 'WeChat confirmed the draft update.' : 'WeChat returned the new draft reference.');
  return { ...outcome, draft: { mediaId, index } };
}

export function validatedDraft(): DraftOutcome {
  return draftOutcome('validated', 'preflight', 'request_write', 'PREFLIGHT_PASSED', 'Local validation completed.');
}

// Link an already complete file so neither a collision nor an interrupted write replaces user data.
export function writeNewFile(destination: string, content: string) {
  const temporary = path.join(path.dirname(destination), '.wechat-output-' + randomUUID());
  const file = fs.openSync(temporary, 'wx', 0o600);
  try {
    fs.writeFileSync(file, content);
    fs.linkSync(temporary, destination);
  } finally {
    try { fs.closeSync(file); }
    finally { fs.unlinkSync(temporary); }
  }
}

function writeLine(stream: Writable, line: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const onError = (error: Error) => reject(error);
    stream.once('error', onError);
    stream.write(line, error => {
      if (error) { reject(error); return; }
      stream.off('error', onError);
      resolve();
    });
  });
}

export async function deliverReceipt<T extends { diagnostics: ReceiptDiagnostic[] }>(receipt: T, destination?: string, allowPath?: (path: string) => boolean) {
  const failed = (channel: string) => receipt.diagnostics.push({
    severity: 'error', code: 'RECEIPT_OUTPUT_FAILED', message: 'Could not write ' + channel + '. Save this result without repeating the command.',
  });
  const line = () => JSON.stringify(receipt) + '\n';
  let ok = true;
  if (destination) {
    try {
      if (allowPath && !allowPath(destination)) throw new Error('Receipt path conflicts with the input directory.');
      writeNewFile(destination, line());
    }
    catch { failed('the receipt file'); ok = false; }
  }
  try { await writeLine(process.stdout, line()); }
  catch {
    failed('stdout');
    // Piped confirmation input does not echo a newline after the stderr prompt.
    await writeLine(process.stderr, '\n' + line());
    ok = false;
  }
  return ok;
}

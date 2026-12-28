import { isIP } from 'node:net';

/** A remote write may have committed. Callers must reconcile before retrying. */
export class UnknownWriteOutcomeError extends Error {
  readonly code = 'WRITE_RESULT_UNKNOWN';

  constructor(operation: string) {
    super(`${operation}: remote write result is unknown; verify the remote state before retrying.`);
    this.name = 'UnknownWriteOutcomeError';
  }
}

export interface WeChatRejectedErrorOptions {
  rejectedIp?: string;
}

function isTrimPunctuation(ch: string): boolean {
  return ch === '.' || ch === ';' || ch === '!' || ch === '?';
}

function trimTokenPunctuation(token: string): string {
  let start = 0;
  let end = token.length;
  while (start < end && isTrimPunctuation(token[start])) start += 1;
  while (end > start && isTrimPunctuation(token[end - 1])) end -= 1;
  return token.slice(start, end);
}

export function extractRejectedIp(errmsg: unknown): string | undefined {
  if (typeof errmsg !== 'string' || errmsg.trim() === '') return undefined;
  const tokens = errmsg.split(/[\s,()[\]{}"'<>]+/);
  for (const raw of tokens) {
    // Strip sentence punctuation without touching ':' so IPv6 addresses remain intact.
    const candidate = trimTokenPunctuation(raw);
    if (candidate && isIP(candidate) !== 0) {
      return candidate;
    }
  }
  return undefined;
}

export class WeChatRejectedError extends Error {
  readonly code = 'WECHAT_REJECTED';
  readonly rejectedIp?: string;

  constructor(operation: string, readonly errcode: number, options?: WeChatRejectedErrorOptions) {
    // Remote errmsg can contain credentials or untrusted payloads.
    // Only a strictly validated IP from 40164 may be surfaced.
    const rejectedIp =
      errcode === 40164 && typeof options?.rejectedIp === 'string' && isIP(options.rejectedIp) !== 0
        ? options.rejectedIp
        : undefined;
    const suffix = rejectedIp ? ` (rejected IP: ${rejectedIp})` : '';
    super(`${operation}: WeChat rejected the request (code ${errcode}).${suffix}`);
    this.name = 'WeChatRejectedError';
    if (rejectedIp) {
      this.rejectedIp = rejectedIp;
    }
  }
}

export class WeChatHttpRejectedError extends Error {
  constructor(operation: string, readonly status: number) {
    super(`${operation}: request failed (HTTP ${status}).`);
    this.name = 'WeChatHttpRejectedError';
  }
}

export function responseObject(data: unknown): Record<string, unknown> | null {
  return data !== null && typeof data === 'object' && !Array.isArray(data)
    ? data as Record<string, unknown> : null;
}

export function checkBusinessError(data: unknown, operation: string): void {
  const obj = responseObject(data);
  const errcode = obj?.errcode;
  if (typeof errcode === 'number' && Number.isFinite(errcode) && errcode !== 0) {
    if (errcode === 40164) {
      const rejectedIp = extractRejectedIp(obj?.errmsg);
      throw new WeChatRejectedError(operation, errcode, rejectedIp ? { rejectedIp } : undefined);
    }
    throw new WeChatRejectedError(operation, errcode);
  }
}

export function requireWriteField(data: unknown, field: string, operation: string): string {
  checkBusinessError(data, operation);
  const value = responseObject(data)?.[field];
  if (typeof value !== 'string' || value.trim() === '') throw new UnknownWriteOutcomeError(operation);
  return value;
}

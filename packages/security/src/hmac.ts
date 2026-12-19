import { createHmac } from 'node:crypto';
import { timingSafeEqualString } from './tokens.js';

const DEFAULT_MAX_SKEW_SECONDS = 300;

export function signWebhookPayload(secret: string, timestampSec: number, rawBody: string): string {
  const message = `${String(timestampSec)}.${rawBody}`;
  const digest = createHmac('sha256', secret).update(message, 'utf8').digest('hex');
  return `t=${String(timestampSec)},v1=${digest}`;
}

export function verifyWebhookSignature(
  secret: string,
  headerValue: string,
  rawBody: string,
  nowSec = Math.floor(Date.now() / 1000),
  maxSkewSeconds = DEFAULT_MAX_SKEW_SECONDS,
): boolean {
  const parts = new Map<string, string>();
  for (const segment of headerValue.split(',')) {
    const idx = segment.indexOf('=');
    if (idx <= 0) continue;
    parts.set(segment.slice(0, idx).trim(), segment.slice(idx + 1).trim());
  }
  const tsRaw = parts.get('t');
  const sig = parts.get('v1');
  if (!tsRaw || !sig || !/^\d+$/.test(tsRaw)) {
    return false;
  }
  const timestampSec = Number(tsRaw);
  if (Math.abs(nowSec - timestampSec) > maxSkewSeconds) {
    return false;
  }
  const expected = createHmac('sha256', secret).update(`${tsRaw}.${rawBody}`, 'utf8').digest('hex');
  return timingSafeEqualString(expected, sig);
}

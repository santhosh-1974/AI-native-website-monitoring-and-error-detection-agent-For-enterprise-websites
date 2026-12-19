import { createHash } from 'node:crypto';
import type { FindingCategory } from '@product-name/shared';

export interface FingerprintInput {
  siteId: string;
  category: FindingCategory;
  message: string;
  url: string;
  stepSignature: string;
  stackTrace?: string | undefined;
}

export function normalizeMessage(raw: string): string {
  return raw
    .replace(/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi, '<uuid>')
    .replace(/\b\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z?\b/g, '<ts>')
    .replace(/\b[0-9a-f]{16,}\b/gi, '<hex>')
    .replace(/\b\d{5,}\b/g, '<num>')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

export function normalizeUrlPattern(rawUrl: string): string {
  try {
    const parsed = new URL(rawUrl);
    const host = parsed.hostname.toLowerCase();
    const path = parsed.pathname
      .split('/')
      .map((seg) => {
        if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(seg)) {
          return ':uuid';
        }
        if (/^\d{5,}$/.test(seg) || /^[0-9a-f]{16,}$/i.test(seg)) {
          return ':id';
        }
        return seg;
      })
      .join('/');
    const queryKeys = [...new Set([...parsed.searchParams.keys()])].sort();
    const query = queryKeys.length > 0 ? `?${queryKeys.map((k) => `${k}=`).join('&')}` : '';
    return `${host}${path}${query}`;
  } catch {
    return normalizeMessage(rawUrl);
  }
}

export function normalizeStackFrames(stackTrace?: string): string {
  if (!stackTrace) return '';
  const frames: string[] = [];
  for (const line of stackTrace.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed.startsWith('at ')) continue;
    // Keep function name and file basename only; strip line/column numbers.
    const match = /^at\s+(?:([^\s(]+)\s+\()?([^():]+)(?::\d+:\d+)?\)?$/.exec(trimmed);
    if (!match) continue;
    const fnName = match[1] ?? '<anon>';
    const rawPath = match[2] ?? '';
    const baseName = rawPath.split(/[\\/]/).pop() ?? rawPath;
    frames.push(`${fnName}@${baseName}`);
    if (frames.length === 3) break;
  }
  return frames.join('>');
}

/**
 * Computes deduplication fingerprint per BACKEND_SCHEMA.md section 7:
 * sha256(site_id | category | normalized_message | normalized_url_pattern | step_signature)
 */
export function computeFindingFingerprint(input: FingerprintInput): string {
  const stackPart = normalizeStackFrames(input.stackTrace);
  const messageNorm = normalizeMessage(input.message);
  const urlNorm = normalizeUrlPattern(input.url);
  const stepNorm = input.stepSignature.trim().toLowerCase().replace(/\s+/g, ' ');
  const material = [input.siteId, input.category, messageNorm, urlNorm, stepNorm, stackPart].join(
    '|',
  );
  return createHash('sha256').update(material, 'utf8').digest('hex');
}

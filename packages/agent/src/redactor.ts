export interface RedactionReport {
  headers: number;
  tokens: number;
  emails: number;
  phones: number;
  longDigits: number;
  queryValues: number;
}

export interface RedactionResult {
  text: string;
  report: RedactionReport;
}

function emptyReport(): RedactionReport {
  return { headers: 0, tokens: 0, emails: 0, phones: 0, longDigits: 0, queryValues: 0 };
}

export function mergeRedactionReports(reports: ReadonlyArray<RedactionReport>): RedactionReport {
  const merged = emptyReport();
  for (const r of reports) {
    merged.headers += r.headers;
    merged.tokens += r.tokens;
    merged.emails += r.emails;
    merged.phones += r.phones;
    merged.longDigits += r.longDigits;
    merged.queryValues += r.queryValues;
  }
  return merged;
}

const SENSITIVE_HEADER_KEYS = new Set([
  'authorization',
  'proxy-authorization',
  'cookie',
  'set-cookie',
  'x-api-key',
  'x-auth-token',
  'x-csrf-token',
]);

/**
 * Redacts headers before storage or AI analysis. Returns counts only.
 */
export function redactHeaders(headers: Readonly<Record<string, string>>): {
  headers: Record<string, string>;
  report: RedactionReport;
} {
  const report = emptyReport();
  const safe: Record<string, string> = {};
  for (const [key, value] of Object.entries(headers)) {
    if (SENSITIVE_HEADER_KEYS.has(key.toLowerCase())) {
      safe[key] = '[REDACTED]';
      report.headers += 1;
    } else {
      const redacted = redactText(value);
      safe[key] = redacted.text;
      report.headers += redacted.report.headers;
      report.tokens += redacted.report.tokens;
      report.emails += redacted.report.emails;
      report.phones += redacted.report.phones;
      report.longDigits += redacted.report.longDigits;
      report.queryValues += redacted.report.queryValues;
    }
  }
  return { headers: safe, report };
}

/**
 * Redacts secrets, tokens, emails, phone numbers, long digit sequences, and
 * query string values. Never returns removed values.
 */
export function redactText(input: string): RedactionResult {
  const report = emptyReport();
  let text = input;

  // Authorization / Cookie / Bearer header snippets
  text = text.replace(
    /\b(authorization|cookie|set-cookie|x-api-key|x-auth-token)\s*[:=]\s*[^\r\n,;]+/gi,
    (_m, name: string) => {
      report.headers += 1;
      return `${name}: [REDACTED]`;
    },
  );

  // Known token prefixes and JWTs
  text = text.replace(
    /\b(?:Bearer\s+[A-Za-z0-9._~+/=-]{8,}|sk-ant-[A-Za-z0-9_-]{8,}|gh[pousr]_[A-Za-z0-9]{12,}|github_pat_[A-Za-z0-9_]{12,}|AKIA[0-9A-Z]{16}|eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,})\b/g,
    () => {
      report.tokens += 1;
      return '[REDACTED_TOKEN]';
    },
  );

  // Query string values in URLs (?foo=bar&baz=qux -> ?foo=[REDACTED]&baz=[REDACTED])
  text = text.replace(/([?&][A-Za-z0-9_.-]+)=([^&\s#"'<>]+)/g, (_m, key: string) => {
    report.queryValues += 1;
    return `${key}=[REDACTED]`;
  });

  // Emails
  text = text.replace(/\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g, () => {
    report.emails += 1;
    return '[REDACTED_EMAIL]';
  });

  // Long digit sequences (payment cards, national IDs, account numbers >= 10 digits)
  text = text.replace(/\b(?:\d[ -]?){10,19}\d\b/g, () => {
    report.longDigits += 1;
    return '[REDACTED_DIGITS]';
  });

  // Phone numbers
  text = text.replace(
    /(?:\+\d{1,3}[\s.-]?)?(?:\(\d{2,4}\)[\s.-]?|\d{3}[\s.-])\d{3}[\s.-]\d{4}\b/g,
    () => {
      report.phones += 1;
      return '[REDACTED_PHONE]';
    },
  );

  return { text, report };
}

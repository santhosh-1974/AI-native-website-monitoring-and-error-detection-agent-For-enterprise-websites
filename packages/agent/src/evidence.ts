import type { FindingCategory, FindingSeverity } from '@product-name/shared';
import {
  mergeRedactionReports,
  redactHeaders,
  redactText,
  type RedactionReport,
} from './redactor.js';

export interface RawFindingEvidence {
  findingId: string;
  category: FindingCategory;
  severity: FindingSeverity;
  title: string;
  stepDescription: string;
  errorMessage: string;
  stackTrace?: string | undefined;
  requestUrl?: string | undefined;
  requestMethod?: string | undefined;
  responseStatus?: number | undefined;
  responseHeaders?: Readonly<Record<string, string>> | undefined;
  domExcerpt?: string | undefined;
}

export interface RedactedEvidenceBundle {
  bundle: {
    category: FindingCategory;
    severity: FindingSeverity;
    title: string;
    stepDescription: string;
    errorMessage: string;
    stackTrace?: string | undefined;
    requestUrl?: string | undefined;
    requestMethod?: string | undefined;
    responseStatus?: number | undefined;
    responseHeaders?: Record<string, string> | undefined;
    domExcerpt?: string | undefined;
  };
  evidenceRefs: string[];
  redactionReport: RedactionReport;
}

const MAX_FIELD_LEN = 1200;
const MAX_DOM_LEN = 800;

/**
 * Builds a bounded, redacted evidence bundle for LLM analysis.
 * Never includes full HTML or HAR payloads.
 */
export function buildEvidenceBundle(raw: RawFindingEvidence): RedactedEvidenceBundle {
  const reports: RedactionReport[] = [];
  const evidenceRefs: string[] = [`finding:${raw.findingId}`];

  const title = redactText(raw.title.slice(0, 300));
  reports.push(title.report);

  const stepDescription = redactText(raw.stepDescription.slice(0, 300));
  reports.push(stepDescription.report);

  const errorMessage = redactText(raw.errorMessage);
  reports.push(errorMessage.report);
  evidenceRefs.push('error_message');

  const bundle: RedactedEvidenceBundle['bundle'] = {
    category: raw.category,
    severity: raw.severity,
    title: title.text.slice(0, 300),
    stepDescription: stepDescription.text.slice(0, 300),
    errorMessage: errorMessage.text.slice(0, MAX_FIELD_LEN),
  };

  if (raw.stackTrace) {
    const stack = redactText(raw.stackTrace);
    bundle.stackTrace = stack.text.slice(0, MAX_FIELD_LEN);
    reports.push(stack.report);
    evidenceRefs.push('stack_trace');
  }
  if (raw.requestUrl) {
    const url = redactText(raw.requestUrl);
    bundle.requestUrl = url.text.slice(0, 500);
    reports.push(url.report);
    evidenceRefs.push('request_url');
  }
  if (raw.requestMethod) {
    bundle.requestMethod = raw.requestMethod.slice(0, 16);
  }
  if (raw.responseStatus !== undefined) {
    bundle.responseStatus = raw.responseStatus;
  }
  if (raw.responseHeaders) {
    const hdr = redactHeaders(raw.responseHeaders);
    bundle.responseHeaders = hdr.headers;
    reports.push(hdr.report);
  }
  if (raw.domExcerpt) {
    const dom = redactText(raw.domExcerpt);
    bundle.domExcerpt = dom.text.slice(0, MAX_DOM_LEN);
    reports.push(dom.report);
    evidenceRefs.push('dom_excerpt');
  }

  return {
    bundle,
    evidenceRefs,
    redactionReport: mergeRedactionReports(reports),
  };
}

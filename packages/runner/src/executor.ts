import type { FindingCategory, FindingSeverity, JourneyStep } from '@product-name/shared';
import { computeFindingFingerprint } from './fingerprint.js';

export interface DetectedProblem {
  category: FindingCategory;
  severity: FindingSeverity;
  title: string;
  message: string;
  url: string;
  stepIndex: number;
  stepDescription: string;
  fingerprint: string;
  stackTrace?: string | undefined;
  responseStatus?: number | undefined;
}

export interface RawStepEvent {
  type:
    | 'js_exception'
    | 'console_error'
    | 'network_failure'
    | 'http_error'
    | 'assertion_failure'
    | 'performance'
    | 'accessibility'
    | 'broken_link';
  message: string;
  url: string;
  status?: number | undefined;
  stackTrace?: string | undefined;
}

export interface DetectorOptions {
  siteId: string;
  verifiedHostname: string;
  thirdPartyAllowList?: ReadonlyArray<string> | undefined;
}

function isFirstPartyOrAllowed(
  url: string,
  verifiedHostname: string,
  allowList: ReadonlyArray<string>,
): boolean {
  try {
    const host = new URL(url).hostname.toLowerCase();
    const primary = verifiedHostname.toLowerCase();
    if (host === primary) return true;
    return allowList.some((allowed) => host === allowed.toLowerCase());
  } catch {
    return true;
  }
}

export function defaultSeverityForEvent(event: RawStepEvent): FindingSeverity {
  if (event.type === 'js_exception' || event.type === 'assertion_failure') {
    return 'critical';
  }
  if (event.type === 'http_error') {
    return (event.status ?? 0) >= 500 ? 'critical' : 'high';
  }
  if (event.type === 'network_failure') {
    return 'high';
  }
  if (event.type === 'console_error' || event.type === 'broken_link') {
    return 'medium';
  }
  return 'low';
}

export function classifyStepEvent(
  event: RawStepEvent,
  stepIndex: number,
  stepDescription: string,
  options: DetectorOptions,
): DetectedProblem | null {
  const allowList = options.thirdPartyAllowList ?? [];
  if (
    (event.type === 'http_error' || event.type === 'network_failure') &&
    !isFirstPartyOrAllowed(event.url, options.verifiedHostname, allowList)
  ) {
    return null;
  }
  if (event.type === 'http_error' && (event.status ?? 0) < 400) {
    return null;
  }

  const fingerprint = computeFindingFingerprint({
    siteId: options.siteId,
    category: event.type,
    message: event.message,
    url: event.url,
    stepSignature: stepDescription,
    stackTrace: event.stackTrace,
  });

  const prefix = event.status ? `HTTP ${String(event.status)}: ` : '';
  const title = `${prefix}${event.message}`.slice(0, 300);

  return {
    category: event.type,
    severity: defaultSeverityForEvent(event),
    title,
    message: event.message,
    url: event.url,
    stepIndex,
    stepDescription,
    fingerprint,
    stackTrace: event.stackTrace,
    responseStatus: event.status,
  };
}

export interface StepExecutionResult {
  stepIndex: number;
  action: JourneyStep['action'];
  description: string;
  status: 'passed' | 'failed' | 'skipped';
  durationMs: number;
  events: RawStepEvent[];
  errorMessage?: string | undefined;
  screenshotPng?: Buffer | undefined;
}

export interface JourneyExecutionDriver {
  executeStep(
    step: JourneyStep,
    stepIndex: number,
    resolvedSecretValue: string | undefined,
  ): Promise<StepExecutionResult>;
  dispose(): Promise<void>;
}

export interface RunExecutionSummary {
  status: 'passed' | 'failed' | 'errored';
  attempt: number;
  flaky: boolean;
  steps: StepExecutionResult[];
  problems: DetectedProblem[];
  errorMessage?: string | undefined;
  durationMs: number;
}

/**
 * Executes a journey with hard step and time limits, retrying once on failure
 * to detect flakiness (PRD R-5, Phase 5.5). Never returns secret values.
 */
export async function executeJourneyWithRetry(
  steps: ReadonlyArray<JourneyStep>,
  driverFactory: () => Promise<JourneyExecutionDriver>,
  options: DetectorOptions & {
    maxDurationMs?: number;
    resolveCredential?: (ref: string) => Promise<string | undefined>;
    beforeDispose?: (driver: JourneyExecutionDriver) => Promise<void>;
  },
): Promise<RunExecutionSummary> {
  const maxDurationMs = Math.min(options.maxDurationMs ?? 300_000, 300_000);
  const startAll = Date.now();
  let lastSummary: RunExecutionSummary | undefined;

  for (let attempt = 1; attempt <= 2; attempt += 1) {
    const driver = await driverFactory();
    const stepResults: StepExecutionResult[] = [];
    const problems: DetectedProblem[] = [];
    let failed = false;

    try {
      for (let i = 0; i < Math.min(steps.length, 50); i += 1) {
        const step = steps[i];
        if (!step) continue;

        if (Date.now() - startAll > maxDurationMs) {
          return {
            status: 'errored',
            attempt,
            flaky: false,
            steps: stepResults,
            problems,
            errorMessage: 'Run exceeded maximum allowed duration.',
            durationMs: Date.now() - startAll,
          };
        }

        const secretVal =
          step.action === 'fill' && step.credentialRef && options.resolveCredential
            ? await options.resolveCredential(step.credentialRef)
            : undefined;

        const res = await driver.executeStep(step, i, secretVal);
        stepResults.push(res);

        for (const ev of res.events) {
          const problem = classifyStepEvent(ev, i, step.description, options);
          if (problem) {
            problems.push(problem);
            failed = true;
          }
        }
        if (res.status === 'failed') {
          failed = true;
          break;
        }
      }

      const summary: RunExecutionSummary = {
        status: failed ? 'failed' : 'passed',
        attempt,
        flaky: attempt === 2 && !failed,
        steps: stepResults,
        problems,
        durationMs: Date.now() - startAll,
      };
      lastSummary = summary;

      if (!failed) {
        return summary;
      }
    } finally {
      if (options.beforeDispose) {
        await options.beforeDispose(driver);
      }
      await driver.dispose();
    }
  }

  return (
    lastSummary ?? {
      status: 'errored',
      attempt: 2,
      flaky: false,
      steps: [],
      problems: [],
      errorMessage: 'Runner did not produce a summary.',
      durationMs: Date.now() - startAll,
    }
  );
}

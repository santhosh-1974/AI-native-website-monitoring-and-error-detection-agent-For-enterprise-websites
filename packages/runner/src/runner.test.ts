import { describe, expect, it } from 'vitest';
import {
  classifyStepEvent,
  computeFindingFingerprint,
  executeJourneyWithRetry,
  type JourneyExecutionDriver,
} from './index.js';

describe('packages/runner fingerprinting', () => {
  it('produces identical fingerprints for dynamic IDs, timestamps, query values, and build line numbers', () => {
    const a = computeFindingFingerprint({
      siteId: 'site-1',
      category: 'http_error',
      message:
        'Order 12345678 failed at 2026-01-01T10:00:00Z for 550e8400-e29b-41d4-a716-446655440000',
      url: 'https://SHOP.example.test/orders/987654?token=abc',
      stepSignature: 'Click Checkout',
      stackTrace: 'at submitOrder (/app/src/checkout.ts:12:4)',
    });
    const b = computeFindingFingerprint({
      siteId: 'site-1',
      category: 'http_error',
      message:
        'Order 99999999 failed at 2026-12-19T12:30:45Z for 111e8400-e29b-41d4-a716-446655440111',
      url: 'https://shop.example.test/orders/111222?token=xyz',
      stepSignature: '  click   checkout ',
      stackTrace: 'at submitOrder (/build/out/checkout.ts:98:11)',
    });
    expect(a).toBe(b);
  });

  it('produces different fingerprints for different categories, steps, or paths', () => {
    const base = {
      siteId: 'site-1',
      category: 'http_error' as const,
      message: 'Request failed',
      url: 'https://shop.example.test/checkout',
      stepSignature: 'Click Pay',
    };
    const fp1 = computeFindingFingerprint(base);
    const fp2 = computeFindingFingerprint({ ...base, category: 'js_exception' });
    const fp3 = computeFindingFingerprint({ ...base, url: 'https://shop.example.test/cart' });
    const fp4 = computeFindingFingerprint({ ...base, stepSignature: 'Click Search' });
    expect(fp1).not.toBe(fp2);
    expect(fp1).not.toBe(fp3);
    expect(fp1).not.toBe(fp4);
  });
});

describe('packages/runner detectors and retry/flaky handling', () => {
  it('ignores third-party HTTP errors unless explicitly allow-listed', () => {
    const opts = { siteId: 's1', verifiedHostname: 'shop.example.test' };
    expect(
      classifyStepEvent(
        {
          type: 'http_error',
          message: 'Failed',
          url: 'https://tracker.thirdparty.test/pixel',
          status: 500,
        },
        0,
        'Open home',
        opts,
      ),
    ).toBeNull();
    expect(
      classifyStepEvent(
        {
          type: 'http_error',
          message: 'Failed',
          url: 'https://tracker.thirdparty.test/pixel',
          status: 500,
        },
        0,
        'Open home',
        { ...opts, thirdPartyAllowList: ['tracker.thirdparty.test'] },
      ),
    ).not.toBeNull();
  });

  it('retries once on failure and marks run flaky when second attempt passes', async () => {
    let attempts = 0;
    const factory = (): Promise<JourneyExecutionDriver> => {
      attempts += 1;
      const shouldFail = attempts === 1;
      return Promise.resolve({
        async executeStep(step, idx) {
          return Promise.resolve({
            stepIndex: idx,
            action: step.action,
            description: step.description,
            status: shouldFail ? 'failed' : 'passed',
            durationMs: 25,
            events: shouldFail
              ? [
                  {
                    type: 'assertion_failure',
                    message: 'Missing text Order confirmed',
                    url: 'https://shop.example.test/checkout',
                  },
                ]
              : [],
          });
        },
        async dispose() {
          return Promise.resolve();
        },
      });
    };

    const result = await executeJourneyWithRetry(
      [{ action: 'goto', description: 'Open store', url: 'https://shop.example.test/' }],
      factory,
      { siteId: 's1', verifiedHostname: 'shop.example.test' },
    );
    expect(result.status).toBe('passed');
    expect(result.attempt).toBe(2);
    expect(result.flaky).toBe(true);
  });
});

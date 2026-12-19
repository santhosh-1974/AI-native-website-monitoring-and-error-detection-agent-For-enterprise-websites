import { describe, expect, it } from 'vitest';
import {
  CONFIDENCE_LEVELS,
  FINDING_CATEGORIES,
  FINDING_SEVERITIES,
  FINDING_STATUSES,
  JOURNEY_STATUSES,
  ROLES,
  RUN_STATUSES,
  RUN_TRIGGERS,
  SITE_STATUSES,
  confidenceSchema,
  findingCategorySchema,
  findingSeveritySchema,
  findingStatusSchema,
  journeyStatusSchema,
  roleSchema,
  runStatusSchema,
  runTriggerSchema,
  siteStatusSchema,
} from './index.js';

describe('packages/shared fixed enumerations', () => {
  it('matches README glossary values exactly', () => {
    expect(ROLES).toEqual(['owner', 'admin', 'member', 'viewer']);
    expect(SITE_STATUSES).toEqual(['pending_verification', 'verified', 'paused']);
    expect(JOURNEY_STATUSES).toEqual(['draft', 'active', 'archived']);
    expect(RUN_STATUSES).toEqual(['queued', 'running', 'passed', 'failed', 'errored', 'canceled']);
    expect(RUN_TRIGGERS).toEqual(['manual', 'schedule']);
    expect(FINDING_STATUSES).toEqual(['open', 'acknowledged', 'resolved', 'ignored']);
    expect(FINDING_SEVERITIES).toEqual(['critical', 'high', 'medium', 'low']);
    expect(FINDING_CATEGORIES).toEqual([
      'js_exception',
      'console_error',
      'network_failure',
      'http_error',
      'assertion_failure',
      'performance',
      'accessibility',
      'broken_link',
    ]);
    expect(CONFIDENCE_LEVELS).toEqual(['low', 'medium', 'high']);
  });

  it('accepts valid values and rejects unknown values', () => {
    expect(roleSchema.safeParse('admin').success).toBe(true);
    expect(roleSchema.safeParse('superadmin').success).toBe(false);

    expect(siteStatusSchema.safeParse('pending_verification').success).toBe(true);
    expect(siteStatusSchema.safeParse('active').success).toBe(false);

    expect(journeyStatusSchema.safeParse('draft').success).toBe(true);
    expect(journeyStatusSchema.safeParse('paused').success).toBe(false);

    expect(runStatusSchema.safeParse('errored').success).toBe(true);
    expect(runStatusSchema.safeParse('error').success).toBe(false);

    expect(runTriggerSchema.safeParse('schedule').success).toBe(true);
    expect(runTriggerSchema.safeParse('webhook').success).toBe(false);

    expect(findingStatusSchema.safeParse('acknowledged').success).toBe(true);
    expect(findingStatusSchema.safeParse('closed').success).toBe(false);

    expect(findingSeveritySchema.safeParse('critical').success).toBe(true);
    expect(findingSeveritySchema.safeParse('p0').success).toBe(false);

    expect(findingCategorySchema.safeParse('js_exception').success).toBe(true);
    expect(findingCategorySchema.safeParse('issue').success).toBe(false);

    expect(confidenceSchema.safeParse('medium').success).toBe(true);
    expect(confidenceSchema.safeParse('certain').success).toBe(false);
  });
});

import { z } from 'zod';

/** Fixed enumerations from docs/README.md glossary. Do not invent synonyms. */

export const ROLES = ['owner', 'admin', 'member', 'viewer'] as const;
export const roleSchema = z.enum(ROLES);
export type Role = z.infer<typeof roleSchema>;

export const SITE_STATUSES = ['pending_verification', 'verified', 'paused'] as const;
export const siteStatusSchema = z.enum(SITE_STATUSES);
export type SiteStatus = z.infer<typeof siteStatusSchema>;

export const JOURNEY_STATUSES = ['draft', 'active', 'archived'] as const;
export const journeyStatusSchema = z.enum(JOURNEY_STATUSES);
export type JourneyStatus = z.infer<typeof journeyStatusSchema>;

export const RUN_STATUSES = [
  'queued',
  'running',
  'passed',
  'failed',
  'errored',
  'canceled',
] as const;
export const runStatusSchema = z.enum(RUN_STATUSES);
export type RunStatus = z.infer<typeof runStatusSchema>;

export const RUN_TRIGGERS = ['manual', 'schedule'] as const;
export const runTriggerSchema = z.enum(RUN_TRIGGERS);
export type RunTrigger = z.infer<typeof runTriggerSchema>;

export const FINDING_STATUSES = ['open', 'acknowledged', 'resolved', 'ignored'] as const;
export const findingStatusSchema = z.enum(FINDING_STATUSES);
export type FindingStatus = z.infer<typeof findingStatusSchema>;

export const FINDING_SEVERITIES = ['critical', 'high', 'medium', 'low'] as const;
export const findingSeveritySchema = z.enum(FINDING_SEVERITIES);
export type FindingSeverity = z.infer<typeof findingSeveritySchema>;

export const FINDING_CATEGORIES = [
  'js_exception',
  'console_error',
  'network_failure',
  'http_error',
  'assertion_failure',
  'performance',
  'accessibility',
  'broken_link',
] as const;
export const findingCategorySchema = z.enum(FINDING_CATEGORIES);
export type FindingCategory = z.infer<typeof findingCategorySchema>;

export const CONFIDENCE_LEVELS = ['low', 'medium', 'high'] as const;
export const confidenceSchema = z.enum(CONFIDENCE_LEVELS);
export type Confidence = z.infer<typeof confidenceSchema>;

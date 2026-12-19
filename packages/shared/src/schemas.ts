import { z } from 'zod';
import {
  FINDING_CATEGORIES,
  FINDING_SEVERITIES,
  FINDING_STATUSES,
  JOURNEY_STATUSES,
  ROLES,
  SITE_STATUSES,
} from './enums.js';

const COMMON_PASSWORDS = new Set([
  'password1234',
  'password12345',
  'password123456',
  '123456789012',
  '12345678901234',
  'qwertyuiopas',
  'letmein12345',
  'admin1234567',
  'welcome12345',
  'changeme1234',
  'iloveyou1234',
  'monkey123456',
  'abc123456789',
]);

export const uuidSchema = z.uuid();

export const passwordSchema = z
  .string()
  .min(12, 'Password must be at least 12 characters')
  .max(200, 'Password must be at most 200 characters')
  .refine((val) => !COMMON_PASSWORDS.has(val.toLowerCase()), 'Password is too common');

export const emailSchema = z
  .email()
  .max(254)
  .transform((v) => v.trim().toLowerCase());

export const signupSchema = z.strictObject({
  email: emailSchema,
  password: passwordSchema,
  displayName: z.string().trim().min(1).max(100),
});

export const loginSchema = z.strictObject({
  email: emailSchema,
  password: z.string().min(1).max(200),
});

export const verifyEmailSchema = z.strictObject({
  token: z.string().min(16).max(256),
});

export const forgotPasswordSchema = z.strictObject({
  email: emailSchema,
});

export const resetPasswordSchema = z.strictObject({
  token: z.string().min(16).max(256),
  password: passwordSchema,
});

export const createOrgSchema = z.strictObject({
  name: z.string().trim().min(2).max(80),
});

export const deleteOrgSchema = z.strictObject({
  confirmName: z.string().trim().min(2).max(80),
});

export const invitableRoleSchema = z.enum(['admin', 'member', 'viewer']);

export const createInvitationSchema = z.strictObject({
  email: emailSchema,
  role: invitableRoleSchema,
});

export const acceptInvitationSchema = z.strictObject({
  token: z.string().min(16).max(256),
});

export const updateMemberRoleSchema = z.strictObject({
  role: z.enum(ROLES),
});

export const createSiteSchema = z.strictObject({
  name: z.string().trim().min(1).max(100),
  baseUrl: z.string().trim().min(8).max(2048),
});

export const updateSiteSchema = z.strictObject({
  name: z.string().trim().min(1).max(100).optional(),
  status: z.enum(['verified', 'paused']).optional(),
});

export const verificationMethodSchema = z.strictObject({
  method: z.enum(['dns_txt', 'http_file']),
});

export const cursorPaginationSchema = z.strictObject({
  cursor: z.string().max(200).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(25),
});

export const siteStatusFilterSchema = z.enum(SITE_STATUSES);
export const journeyStatusFilterSchema = z.enum(JOURNEY_STATUSES);

export const findingFilterSchema = z.strictObject({
  status: z.enum(FINDING_STATUSES).optional(),
  severity: z.enum(FINDING_SEVERITIES).optional(),
  category: z.enum(FINDING_CATEGORIES).optional(),
  from: z.iso.datetime().optional(),
  to: z.iso.datetime().optional(),
  cursor: z.string().max(200).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(25),
});

export const updateFindingStatusSchema = z.strictObject({
  status: z.enum(FINDING_STATUSES),
});

const boundedTargetSchema = z.strictObject({
  by: z.enum(['role', 'text', 'test_id', 'label', 'css']),
  value: z.string().trim().min(1).max(200),
  name: z.string().trim().min(1).max(200).optional(),
});

export const journeyStepSchema = z.discriminatedUnion('action', [
  z.strictObject({
    action: z.literal('goto'),
    description: z.string().trim().min(1).max(200),
    url: z.string().trim().min(1).max(2048),
    timeoutMs: z.number().int().min(100).max(30_000).optional(),
  }),
  z.strictObject({
    action: z.literal('click'),
    description: z.string().trim().min(1).max(200),
    target: boundedTargetSchema,
    timeoutMs: z.number().int().min(100).max(30_000).optional(),
  }),
  z
    .strictObject({
      action: z.literal('fill'),
      description: z.string().trim().min(1).max(200),
      target: boundedTargetSchema,
      value: z.string().max(500).optional(),
      credentialRef: z.string().trim().min(1).max(80).optional(),
      isPasswordField: z.boolean().optional(),
      timeoutMs: z.number().int().min(100).max(30_000).optional(),
    })
    .refine(
      (step) => (step.value !== undefined) !== (step.credentialRef !== undefined),
      'fill step requires either value or credentialRef, not both',
    )
    .refine(
      (step) => !(step.isPasswordField === true && step.value !== undefined),
      'literal values are rejected for password fields; use credentialRef',
    ),
  z.strictObject({
    action: z.literal('assert_text'),
    description: z.string().trim().min(1).max(200),
    text: z.string().trim().min(1).max(500),
    target: boundedTargetSchema.optional(),
    timeoutMs: z.number().int().min(100).max(30_000).optional(),
  }),
  z.strictObject({
    action: z.literal('assert_url'),
    description: z.string().trim().min(1).max(200),
    pattern: z.string().trim().min(1).max(500),
    timeoutMs: z.number().int().min(100).max(30_000).optional(),
  }),
  z.strictObject({
    action: z.literal('wait_for'),
    description: z.string().trim().min(1).max(200),
    target: boundedTargetSchema.optional(),
    timeoutMs: z.number().int().min(100).max(30_000).default(5_000),
  }),
]);

export type JourneyStep = z.infer<typeof journeyStepSchema>;

export const journeyStepsSchema = z.array(journeyStepSchema).min(1).max(50);

export const ALLOWED_SCHEDULES = [5, 15, 30, 60, 1440] as const;

export const createJourneySchema = z.strictObject({
  name: z.string().trim().min(1).max(120),
  description: z.string().trim().max(500).optional(),
  steps: journeyStepsSchema,
  source: z.enum(['manual', 'ai_generated']).default('manual'),
});

export const updateJourneySchema = z.strictObject({
  name: z.string().trim().min(1).max(120).optional(),
  description: z.string().trim().max(500).optional(),
  status: z.enum(['draft', 'active', 'archived']).optional(),
  scheduleMinutes: z
    .number()
    .int()
    .refine((v): v is 5 | 15 | 30 | 60 | 1440 =>
      (ALLOWED_SCHEDULES as readonly number[]).includes(v),
    )
    .nullable()
    .optional(),
});

export const createJourneyVersionSchema = z.strictObject({
  steps: journeyStepsSchema,
  source: z.enum(['manual', 'ai_generated']).default('manual'),
});

export const triggerRunSchema = z.strictObject({
  idempotencyKey: z.string().trim().min(1).max(128).optional(),
});

export const createSiteCredentialSchema = z.strictObject({
  label: z.string().trim().min(1).max(80),
  value: z.string().min(1).max(2000),
});

export const createAlertRuleSchema = z.strictObject({
  siteId: uuidSchema.nullable().optional(),
  minSeverity: z.enum(FINDING_SEVERITIES),
  channel: z.enum(['email', 'webhook']),
  target: z.string().trim().min(3).max(2048),
  enabled: z.boolean().default(true),
});

export const updateAlertRuleSchema = z.strictObject({
  minSeverity: z.enum(FINDING_SEVERITIES).optional(),
  enabled: z.boolean().optional(),
  target: z.string().trim().min(3).max(2048).optional(),
});

export const aiAnalysisOutputSchema = z.strictObject({
  summary: z.string().trim().min(1).max(1000),
  probable_cause: z.string().trim().min(1).max(2000),
  confidence: z.enum(['low', 'medium', 'high']),
  suggested_actions: z.array(z.string().trim().min(1).max(400)).min(1).max(10),
  suggested_patch: z.string().max(4000).nullable(),
});

export type AiAnalysisOutput = z.infer<typeof aiAnalysisOutputSchema>;

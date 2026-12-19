import { z } from 'zod';

const portSchema = z.coerce.number().int().min(1).max(65535);

const nonEmptyString = z.string().trim().min(1);

const httpUrlSchema = z.string().url().refine((value) => {
  const parsed = new URL(value);
  return parsed.protocol === 'http:' || parsed.protocol === 'https:';
}, 'Must use http or https scheme');

const postgresUrlSchema = z.string().url().refine((value) => {
  const parsed = new URL(value);
  return parsed.protocol === 'postgres:' || parsed.protocol === 'postgresql:';
}, 'Must use postgres or postgresql scheme');

const redisUrlSchema = z.string().url().refine((value) => {
  const parsed = new URL(value);
  return parsed.protocol === 'redis:' || parsed.protocol === 'rediss:';
}, 'Must use redis or rediss scheme');

const base64Key32Schema = z.string().refine((value) => {
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(value)) {
    return false;
  }
  return Buffer.from(value, 'base64').byteLength === 32;
}, 'Must be a base64-encoded 32-byte key');

const booleanStringSchema = z.enum(['true', 'false']).transform((value) => value === 'true');

export const envSchema = z.strictObject({
  NODE_ENV: z.enum(['development', 'test', 'staging', 'production']),
  API_PORT: portSchema,
  DASHBOARD_ORIGIN: httpUrlSchema,
  API_PUBLIC_URL: httpUrlSchema,

  DATABASE_URL: postgresUrlSchema,
  REDIS_URL: redisUrlSchema,

  SESSION_SECRET: z.string().min(32, 'Must be at least 32 characters'),
  MASTER_KEY: base64Key32Schema,
  MASTER_KEY_VERSION: z.coerce.number().int().min(1),

  S3_ENDPOINT: httpUrlSchema,
  S3_REGION: nonEmptyString,
  S3_BUCKET: nonEmptyString,
  S3_ACCESS_KEY_ID: nonEmptyString,
  S3_SECRET_ACCESS_KEY: nonEmptyString,
  S3_FORCE_PATH_STYLE: booleanStringSchema,

  SMTP_HOST: nonEmptyString,
  SMTP_PORT: portSchema,
  EMAIL_FROM: z.string().email(),

  ANTHROPIC_API_KEY: nonEmptyString.optional(),
  LLM_MODEL: nonEmptyString.optional(),
  LLM_DAILY_ORG_TOKEN_BUDGET: z.coerce.number().int().min(1).optional(),

  CRAWLER_USER_AGENT: nonEmptyString,
  CRAWLER_DOCS_URL: httpUrlSchema,
});

export type AppEnv = z.infer<typeof envSchema>;

const CONFIG_KEYS = Object.keys(envSchema.shape) as ReadonlyArray<keyof typeof envSchema.shape>;

export class ConfigError extends Error {
  public readonly issues: ReadonlyArray<{ field: string; message: string }>;

  public constructor(issues: ReadonlyArray<{ field: string; message: string }>) {
    const summary = issues.map((issue) => `${issue.field}: ${issue.message}`).join('; ');
    super(`Invalid environment configuration: ${summary}`);
    this.name = 'ConfigError';
    this.issues = issues;
  }
}

function pickKnownEnv(raw: NodeJS.ProcessEnv): Record<string, string | undefined> {
  const picked: Record<string, string | undefined> = {};
  for (const key of CONFIG_KEYS) {
    const value = raw[key];
    if (value !== undefined && value !== '') {
      picked[key] = value;
    }
  }
  return picked;
}

/**
 * Parses and validates environment variables. Throws ConfigError without
 * ever echoing raw environment values so secrets cannot leak into logs.
 */
export function parseEnv(raw: NodeJS.ProcessEnv = process.env): AppEnv {
  const result = envSchema.safeParse(pickKnownEnv(raw));
  if (!result.success) {
    const issues = result.error.issues.map((issue) => ({
      field: issue.path.join('.') || '(root)',
      message: issue.message,
    }));
    throw new ConfigError(issues);
  }
  return result.data;
}

/**
 * Strict validation helper for explicit config objects (rejects unknown keys).
 */
export function parseStrictConfig(raw: unknown): AppEnv {
  const result = envSchema.safeParse(raw);
  if (!result.success) {
    const issues = result.error.issues.map((issue) => ({
      field: issue.path.join('.') || '(root)',
      message: issue.message,
    }));
    throw new ConfigError(issues);
  }
  return result.data;
}

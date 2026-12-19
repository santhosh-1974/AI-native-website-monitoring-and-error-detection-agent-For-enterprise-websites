import { describe, expect, it } from 'vitest';
import { ConfigError, parseEnv, parseStrictConfig } from './env.js';

const VALID_MASTER_KEY = Buffer.alloc(32, 7).toString('base64');

function buildValidEnv(): NodeJS.ProcessEnv {
  return {
    NODE_ENV: 'test',
    API_PORT: '3000',
    DASHBOARD_ORIGIN: 'http://localhost:5173',
    API_PUBLIC_URL: 'http://localhost:3000',
    DATABASE_URL: 'postgresql://app_user:synthetic-pass@localhost:5432/product_test',
    REDIS_URL: 'redis://localhost:6379',
    SESSION_SECRET: 's'.repeat(40),
    MASTER_KEY: VALID_MASTER_KEY,
    MASTER_KEY_VERSION: '1',
    S3_ENDPOINT: 'http://localhost:9000',
    S3_REGION: 'us-east-1',
    S3_BUCKET: 'artifacts-local',
    S3_ACCESS_KEY_ID: 'synthetic-access-key',
    S3_SECRET_ACCESS_KEY: 'synthetic-secret-value',
    S3_FORCE_PATH_STYLE: 'true',
    SMTP_HOST: 'localhost',
    SMTP_PORT: '1025',
    EMAIL_FROM: 'noreply@example.test',
    CRAWLER_USER_AGENT: 'PRODUCT_NAME-Bot/0.1',
    CRAWLER_DOCS_URL: 'https://example.test/security',
  };
}

describe('packages/config parseEnv', () => {
  it('parses a valid environment and coerces numeric and boolean fields', () => {
    const parsed = parseEnv(buildValidEnv());

    expect(parsed.NODE_ENV).toBe('test');
    expect(parsed.API_PORT).toBe(3000);
    expect(parsed.MASTER_KEY_VERSION).toBe(1);
    expect(parsed.S3_FORCE_PATH_STYLE).toBe(true);
    expect(parsed.SMTP_PORT).toBe(1025);
  });

  it('throws ConfigError when required variables are missing', () => {
    const env = buildValidEnv();
    delete env['DATABASE_URL'];
    delete env['SESSION_SECRET'];

    expect(() => parseEnv(env)).toThrow(ConfigError);
    try {
      parseEnv(env);
    } catch (err) {
      expect(err).toBeInstanceOf(ConfigError);
      const fields = (err as ConfigError).issues.map((i) => i.field);
      expect(fields).toContain('DATABASE_URL');
      expect(fields).toContain('SESSION_SECRET');
    }
  });

  it('never leaks raw secret values in validation error messages', () => {
    const secret = 'SUPER_SHORT_LEAK_CANARY';
    const env = buildValidEnv();
    env['SESSION_SECRET'] = secret;
    env['MASTER_KEY'] = 'INVALID_MASTER_KEY_CANARY';

    try {
      parseEnv(env);
      expect.fail('Expected parseEnv to throw');
    } catch (err) {
      expect(err).toBeInstanceOf(ConfigError);
      const message = (err as ConfigError).message;
      expect(message).not.toContain(secret);
      expect(message).not.toContain('INVALID_MASTER_KEY_CANARY');
    }
  });

  it('rejects invalid URL schemes', () => {
    const env = buildValidEnv();
    env['DATABASE_URL'] = 'http://not-postgres.local';
    env['REDIS_URL'] = 'http://not-redis.local';
    env['DASHBOARD_ORIGIN'] = 'ftp://invalid.local';

    try {
      parseEnv(env);
      expect.fail('Expected parseEnv to throw');
    } catch (err) {
      expect(err).toBeInstanceOf(ConfigError);
      const fields = (err as ConfigError).issues.map((i) => i.field);
      expect(fields).toContain('DATABASE_URL');
      expect(fields).toContain('REDIS_URL');
      expect(fields).toContain('DASHBOARD_ORIGIN');
    }
  });

  it('ignores unrelated process environment variables in parseEnv', () => {
    const env = buildValidEnv();
    env['PATH'] = '/usr/bin';
    env['UNRELATED_VAR'] = 'ok';

    expect(() => parseEnv(env)).not.toThrow();
  });

  it('rejects unknown keys in parseStrictConfig', () => {
    const raw = { ...buildValidEnv(), UNKNOWN_EXTRA_KEY: 'unexpected' };

    expect(() => parseStrictConfig(raw)).toThrow(ConfigError);
  });
});

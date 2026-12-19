import { Writable } from 'node:stream';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import { createDbPool, runMigrations, type DbPool } from '@product-name/db';
import { createApp } from './app.js';
import type { GitHubOAuthClient } from './auth.js';
import { MemoryEmailSender } from './email.js';
import { createLogger } from './logger.js';
import { RateLimiter } from './rate-limit.js';

const APP_DB_URL = process.env['TEST_DATABASE_URL'];
const MIGRATION_DB_URL = process.env['TEST_MIGRATION_DATABASE_URL'];

const describeApi = APP_DB_URL && MIGRATION_DB_URL ? describe : describe.skip;

interface ErrorBody {
  error: { code: string; message: string; requestId: string };
}

interface OrgBody {
  id: string;
}

interface AuditBody {
  items: Array<{ action: string }>;
}

interface MessageBody {
  message: string;
}

function asError(body: unknown): ErrorBody {
  return body as ErrorBody;
}

function asOrg(body: unknown): OrgBody {
  return body as OrgBody;
}

function asAudit(body: unknown): AuditBody {
  return body as AuditBody;
}

function asMessage(body: unknown): MessageBody {
  return body as MessageBody;
}

function extractTokenFromEmail(text: string): string {
  const match = /token=([^&\s]+)/.exec(text) ?? /\/invitations\/([^?\s]+)/.exec(text);
  if (!match?.[1]) {
    throw new Error(`No token found in email body: ${text}`);
  }
  return decodeURIComponent(match[1]);
}

function getCookieValue(setCookies: string[] | string | undefined, name: string): string {
  const list = Array.isArray(setCookies) ? setCookies : setCookies ? [setCookies] : [];
  for (const cookie of list) {
    if (cookie.startsWith(`${name}=`)) {
      return cookie.slice(name.length + 1).split(';')[0] ?? '';
    }
  }
  return '';
}

describe('pino log redaction leakage suite', () => {
  it('redacts passwords, tokens, cookies, authorization headers, secrets, and AI prompts', () => {
    const chunks: string[] = [];
    const stream = new Writable({
      write(chunk, _encoding, callback) {
        chunks.push(Buffer.from(chunk).toString('utf8'));
        callback();
      },
    });
    const logger = createLogger(stream);

    logger.info(
      {
        password: 'CANARY_PASSWORD_123',
        token: 'CANARY_TOKEN_456',
        secret: 'CANARY_SECRET_789',
        prompt: 'CANARY_PROMPT_PAGE_CONTENT',
        nested: { apiKey: 'CANARY_API_KEY_000', authorization: 'Bearer CANARY_BEARER' },
        req: {
          headers: { cookie: 'pn_session=CANARY_COOKIE', authorization: 'Bearer CANARY_AUTH' },
        },
      },
      'test redaction',
    );

    const output = chunks.join('');
    expect(output).not.toContain('CANARY_PASSWORD_123');
    expect(output).not.toContain('CANARY_TOKEN_456');
    expect(output).not.toContain('CANARY_SECRET_789');
    expect(output).not.toContain('CANARY_PROMPT_PAGE_CONTENT');
    expect(output).not.toContain('CANARY_API_KEY_000');
    expect(output).not.toContain('CANARY_BEARER');
    expect(output).not.toContain('CANARY_COOKIE');
    expect(output).not.toContain('CANARY_AUTH');
    expect(output).toContain('[REDACTED]');
  });
});

describeApi(
  'apps/api auth and organizations integration (US-01, US-02, US-14, US-15, US-16)',
  () => {
    let pool: DbPool;
    let initialized = false;
    const emailSender = new MemoryEmailSender();
    const mockGithub: GitHubOAuthClient = {
      buildAuthorizeUrl: (state) => `https://github.com/login/oauth/authorize?state=${state}`,
      async exchangeCodeForUser(code) {
        if (code === 'valid-gh-code') {
          return Promise.resolve({
            githubUserId: 900001,
            email: 'gh-user@example.test',
            displayName: 'GitHub Test User',
          });
        }
        throw new Error('Bad code');
      },
    };

    let app: ReturnType<typeof createApp>;

    beforeAll(async () => {
      await runMigrations({ databaseUrl: MIGRATION_DB_URL ?? '', direction: 'up' });
      pool = createDbPool({
        connectionString: APP_DB_URL ?? '',
        max: 8,
        applicationName: 'api-test',
      });
      initialized = true;
      app = createApp({
        pool,
        emailSender,
        dashboardOrigin: 'http://localhost:5173',
        isSecureEnv: false,
        githubOAuth: mockGithub,
        loginLimiter: new RateLimiter(50, 60_000),
        signupLimiter: new RateLimiter(50, 60_000),
        resetLimiter: new RateLimiter(50, 60_000),
      });
    });

    afterAll(async () => {
      if (initialized) {
        await pool.end();
      }
    });

    it('returns 401 for unauthenticated access to private routes and rejects unknown fields', async () => {
      const me = await request(app).get('/api/v1/me');
      expect(me.status).toBe(401);
      expect(asError(me.body).error.code).toBe('UNAUTHENTICATED');

      const badSignup = await request(app).post('/api/v1/auth/signup').send({
        email: 'strict@example.test',
        password: 'ValidPassword1234!',
        displayName: 'Strict User',
        role: 'owner',
      });
      expect(badSignup.status).toBe(400);
      expect(asError(badSignup.body).error.code).toBe('VALIDATION_ERROR');
    });

    it('runs signup -> verify -> login -> CSRF -> org -> invite -> accept -> isolation -> reset password', async () => {
      emailSender.clear();
      const emailA = `alice-${String(Date.now())}@example.test`;
      const emailB = `bob-${String(Date.now())}@example.test`;
      const passwordA = 'StrongAlicePassword!99';
      const passwordB = 'StrongBobPassword!99';

      // Signup A
      const signupA = await request(app).post('/api/v1/auth/signup').send({
        email: emailA,
        password: passwordA,
        displayName: 'Alice Owner',
      });
      expect(signupA.status).toBe(201);
      const verifyTokenA = extractTokenFromEmail(emailSender.sent[0]?.text ?? '');

      // Login before verify succeeds for /me but cannot create org
      const loginUnverified = await request(app)
        .post('/api/v1/auth/login')
        .send({ email: emailA, password: passwordA });
      expect(loginUnverified.status).toBe(200);
      const csrfUnv = getCookieValue(loginUnverified.headers['set-cookie'], 'pn_csrf');
      const sessUnv = getCookieValue(loginUnverified.headers['set-cookie'], 'pn_session');
      const blockedOrg = await request(app)
        .post('/api/v1/orgs')
        .set('Cookie', [`pn_session=${sessUnv}`, `pn_csrf=${csrfUnv}`])
        .set('X-CSRF-Token', csrfUnv)
        .send({ name: 'Should Fail' });
      expect(blockedOrg.status).toBe(403);

      // Wrong credentials return generic 401 message
      const badLogin = await request(app)
        .post('/api/v1/auth/login')
        .send({ email: emailA, password: 'WrongPassword123!' });
      const unknownLogin = await request(app)
        .post('/api/v1/auth/login')
        .send({ email: 'nobody@example.test', password: 'WrongPassword123!' });
      expect(badLogin.status).toBe(401);
      expect(unknownLogin.status).toBe(401);
      expect(asError(badLogin.body).error.message).toBe(asError(unknownLogin.body).error.message);

      // Verify A
      const verifiedA = await request(app)
        .post('/api/v1/auth/verify-email')
        .send({ token: verifyTokenA });
      expect(verifiedA.status).toBe(200);

      // Re-login A
      const loginA = await request(app)
        .post('/api/v1/auth/login')
        .send({ email: emailA, password: passwordA });
      const cookieA = [
        `pn_session=${getCookieValue(loginA.headers['set-cookie'], 'pn_session')}`,
        `pn_csrf=${getCookieValue(loginA.headers['set-cookie'], 'pn_csrf')}`,
      ];
      const csrfA = getCookieValue(loginA.headers['set-cookie'], 'pn_csrf');

      // Missing CSRF token is blocked on state-changing routes
      const noCsrf = await request(app)
        .post('/api/v1/orgs')
        .set('Cookie', cookieA)
        .send({ name: 'No CSRF Org' });
      expect(noCsrf.status).toBe(403);

      // Create Org A
      const orgARes = await request(app)
        .post('/api/v1/orgs')
        .set('Cookie', cookieA)
        .set('X-CSRF-Token', csrfA)
        .send({ name: 'Alice Enterprise' });
      expect(orgARes.status).toBe(201);
      const orgAId = asOrg(orgARes.body).id;

      // Sign up & verify B in a separate org
      emailSender.clear();
      await request(app).post('/api/v1/auth/signup').send({
        email: emailB,
        password: passwordB,
        displayName: 'Bob Other',
      });
      const verifyTokenB = extractTokenFromEmail(emailSender.sent[0]?.text ?? '');
      await request(app).post('/api/v1/auth/verify-email').send({ token: verifyTokenB });
      const loginB = await request(app)
        .post('/api/v1/auth/login')
        .send({ email: emailB, password: passwordB });
      const cookieB = [
        `pn_session=${getCookieValue(loginB.headers['set-cookie'], 'pn_session')}`,
        `pn_csrf=${getCookieValue(loginB.headers['set-cookie'], 'pn_csrf')}`,
      ];
      const csrfB = getCookieValue(loginB.headers['set-cookie'], 'pn_csrf');

      // Cross-tenant isolation: Bob gets 404 on Alice's org members and audit logs
      const bobMembers = await request(app)
        .get(`/api/v1/orgs/${orgAId}/members`)
        .set('Cookie', cookieB);
      expect(bobMembers.status).toBe(404);
      const bobAudit = await request(app)
        .get(`/api/v1/orgs/${orgAId}/audit-logs`)
        .set('Cookie', cookieB);
      expect(bobAudit.status).toBe(404);

      // Alice invites Bob as viewer, Bob accepts
      emailSender.clear();
      const inviteRes = await request(app)
        .post(`/api/v1/orgs/${orgAId}/invitations`)
        .set('Cookie', cookieA)
        .set('X-CSRF-Token', csrfA)
        .send({ email: emailB, role: 'viewer' });
      expect(inviteRes.status).toBe(201);
      const inviteToken = extractTokenFromEmail(emailSender.sent[0]?.text ?? '');
      const acceptRes = await request(app)
        .post('/api/v1/invitations/accept')
        .set('Cookie', cookieB)
        .set('X-CSRF-Token', csrfB)
        .send({ token: inviteToken });
      expect(acceptRes.status).toBe(200);

      // Viewer cannot read audit logs or invite others (403)
      const viewerAudit = await request(app)
        .get(`/api/v1/orgs/${orgAId}/audit-logs`)
        .set('Cookie', cookieB);
      expect(viewerAudit.status).toBe(403);

      // Owner can read audit logs (shows org.created, invitation.created, invitation.accepted)
      const ownerAudit = await request(app)
        .get(`/api/v1/orgs/${orgAId}/audit-logs`)
        .set('Cookie', cookieA);
      expect(ownerAudit.status).toBe(200);
      const actions = asAudit(ownerAudit.body).items.map((i) => i.action);
      expect(actions).toContain('org.created');
      expect(actions).toContain('invitation.created');
      expect(actions).toContain('invitation.accepted');

      // Password reset: generic response for unknown email, single-use token, invalidates all sessions
      emailSender.clear();
      const forgotUnknown = await request(app)
        .post('/api/v1/auth/forgot-password')
        .send({ email: 'does-not-exist@example.test' });
      const forgotKnown = await request(app)
        .post('/api/v1/auth/forgot-password')
        .send({ email: emailA });
      expect(forgotUnknown.status).toBe(200);
      expect(forgotKnown.status).toBe(200);
      expect(asMessage(forgotUnknown.body).message).toBe(asMessage(forgotKnown.body).message);
      const resetToken = extractTokenFromEmail(emailSender.sent[0]?.text ?? '');

      const resetOk = await request(app)
        .post('/api/v1/auth/reset-password')
        .send({ token: resetToken, password: 'BrandNewAlicePassword!99' });
      expect(resetOk.status).toBe(200);

      // Old session cookie is invalidated
      const staleMe = await request(app).get('/api/v1/me').set('Cookie', cookieA);
      expect(staleMe.status).toBe(401);

      // Reusing reset token fails
      const resetReuse = await request(app)
        .post('/api/v1/auth/reset-password')
        .send({ token: resetToken, password: 'AnotherPassword!99' });
      expect(resetReuse.status).toBe(400);

      // GitHub OAuth checks state parameter
      const ghStart = await request(app).get('/api/v1/auth/github');
      expect(ghStart.status).toBe(302);
      const ghState = getCookieValue(ghStart.headers['set-cookie'], 'pn_oauth_state');
      const badState = await request(app)
        .get('/api/v1/auth/github/callback?code=valid-gh-code&state=wrong')
        .set('Cookie', [`pn_oauth_state=${ghState}`]);
      expect(badState.status).toBe(403);
      const goodGh = await request(app)
        .get(`/api/v1/auth/github/callback?code=valid-gh-code&state=${encodeURIComponent(ghState)}`)
        .set('Cookie', [`pn_oauth_state=${ghState}`]);
      expect(goodGh.status).toBe(302);
      expect(getCookieValue(goodGh.headers['set-cookie'], 'pn_session')).not.toBe('');
    });

    it('enforces login rate limiting', async () => {
      const strictApp = createApp({
        pool,
        emailSender,
        dashboardOrigin: 'http://localhost:5173',
        isSecureEnv: false,
        loginLimiter: new RateLimiter(2, 60_000),
      });
      const first = await request(strictApp)
        .post('/api/v1/auth/login')
        .send({ email: 'rl@example.test', password: 'WrongPassword123!' });
      const second = await request(strictApp)
        .post('/api/v1/auth/login')
        .send({ email: 'rl@example.test', password: 'WrongPassword123!' });
      const third = await request(strictApp)
        .post('/api/v1/auth/login')
        .send({ email: 'rl@example.test', password: 'WrongPassword123!' });
      expect(first.status).toBe(401);
      expect(second.status).toBe(401);
      expect(third.status).toBe(429);
      expect(asError(third.body).error.code).toBe('RATE_LIMITED');
    });
  },
);

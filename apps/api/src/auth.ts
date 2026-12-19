import { Router, type Response } from 'express';
import type { DbPool } from '@product-name/db';
import { withOrgTransaction, withUserTransaction } from '@product-name/db';
import {
  generateCsrfToken,
  generateOpaqueToken,
  hashPassword,
  hashToken,
  timingSafeEqualString,
  verifyPassword,
} from '@product-name/security';
import {
  AppError,
  forgotPasswordSchema,
  loginSchema,
  resetPasswordSchema,
  signupSchema,
  verifyEmailSchema,
} from '@product-name/shared';
import { writeAuditLog } from './audit.js';
import type { EmailSender } from './email.js';
import {
  CSRF_COOKIE_NAME,
  SESSION_COOKIE_NAME,
  parseBody,
  requireAuth,
  verifyCsrf,
} from './middleware.js';
import { RateLimiter, rateLimitMiddleware } from './rate-limit.js';

const OAUTH_STATE_COOKIE = 'pn_oauth_state';
const SESSION_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000;
const VERIFY_TOKEN_TTL_MS = 24 * 60 * 60 * 1000;
const RESET_TOKEN_TTL_MS = 60 * 60 * 1000;
const DUMMY_ARGON_HASH =
  '$argon2id$v=19$m=19456,t=2,p=1$AAAAAAAAAAAAAAAAAAAAAA$AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';

export interface GitHubOAuthClient {
  buildAuthorizeUrl(state: string): string;
  exchangeCodeForUser(
    code: string,
  ): Promise<{ githubUserId: number; email: string; displayName: string }>;
}

export interface AuthRouterDeps {
  pool: DbPool;
  emailSender: EmailSender;
  dashboardOrigin: string;
  isSecureEnv: boolean;
  githubOAuth?: GitHubOAuthClient | undefined;
  loginLimiter?: RateLimiter | undefined;
  signupLimiter?: RateLimiter | undefined;
  resetLimiter?: RateLimiter | undefined;
}

function setSessionCookies(
  res: Response,
  rawSessionToken: string,
  csrfToken: string,
  isSecureEnv: boolean,
): void {
  res.cookie(SESSION_COOKIE_NAME, rawSessionToken, {
    httpOnly: true,
    secure: isSecureEnv,
    sameSite: 'lax',
    path: '/',
    maxAge: SESSION_MAX_AGE_MS,
  });
  res.cookie(CSRF_COOKIE_NAME, csrfToken, {
    httpOnly: false,
    secure: isSecureEnv,
    sameSite: 'lax',
    path: '/',
    maxAge: SESSION_MAX_AGE_MS,
  });
}

function clearSessionCookies(res: Response, isSecureEnv: boolean): void {
  res.clearCookie(SESSION_COOKIE_NAME, {
    httpOnly: true,
    secure: isSecureEnv,
    sameSite: 'lax',
    path: '/',
  });
  res.clearCookie(CSRF_COOKIE_NAME, {
    httpOnly: false,
    secure: isSecureEnv,
    sameSite: 'lax',
    path: '/',
  });
}

async function createSessionForUser(
  pool: DbPool,
  userId: string,
  ip: string | undefined,
  userAgent: string | undefined,
): Promise<{ rawToken: string; csrfToken: string }> {
  const rawToken = generateOpaqueToken(32);
  const csrfToken = generateCsrfToken();
  const tokenHash = hashToken(rawToken);
  const expiresAt = new Date(Date.now() + SESSION_MAX_AGE_MS);

  await pool.query(
    `INSERT INTO sessions (user_id, token_hash, expires_at, ip, user_agent)
     VALUES ($1, $2, $3, $4, $5)`,
    [userId, tokenHash, expiresAt, ip ?? null, userAgent ?? null],
  );
  return { rawToken, csrfToken };
}

export function createAuthRouter(deps: AuthRouterDeps): Router {
  const router = Router();
  const loginIpLimiter = deps.loginLimiter ?? new RateLimiter(20, 15 * 60 * 1000);
  const loginAccountLimiter = new RateLimiter(10, 15 * 60 * 1000);
  const signupLimiter = deps.signupLimiter ?? new RateLimiter(10, 60 * 60 * 1000);
  const resetLimiter = deps.resetLimiter ?? new RateLimiter(10, 60 * 60 * 1000);

  router.post(
    '/auth/signup',
    rateLimitMiddleware(signupLimiter, (req) => `signup:${req.ip ?? 'unknown'}`),
    async (req, res, next) => {
      try {
        const input = parseBody(signupSchema, req.body);
        const existing = await deps.pool.query<{ id: string }>(
          'SELECT id FROM users WHERE email = $1',
          [input.email],
        );

        if (existing.rows.length === 0) {
          const passwordHash = await hashPassword(input.password);
          const created = await deps.pool.query<{ id: string }>(
            `INSERT INTO users (email, password_hash, display_name)
             VALUES ($1, $2, $3)
             RETURNING id`,
            [input.email, passwordHash, input.displayName],
          );
          const userId = created.rows[0]?.id;
          if (userId) {
            const rawToken = generateOpaqueToken(32);
            const expiresAt = new Date(Date.now() + VERIFY_TOKEN_TTL_MS);
            await deps.pool.query(
              `INSERT INTO email_tokens (user_id, purpose, token_hash, expires_at)
               VALUES ($1, 'verify_email', $2, $3)`,
              [userId, hashToken(rawToken), expiresAt],
            );
            const verifyUrl = `${deps.dashboardOrigin}/verify?token=${encodeURIComponent(rawToken)}`;
            await deps.emailSender.send({
              to: input.email,
              subject: 'Verify your email address',
              text: `Verify your email address by opening this link: ${verifyUrl}`,
            });
          }
        }

        res.status(201).json({
          message: 'If the email is eligible, a verification link has been sent.',
        });
      } catch (err) {
        next(err);
      }
    },
  );

  router.post('/auth/verify-email', async (req, res, next) => {
    try {
      const input = parseBody(verifyEmailSchema, req.body);
      const tokenHash = hashToken(input.token);
      const tokenRes = await deps.pool.query<{
        id: string;
        user_id: string;
        expires_at: Date;
        used_at: Date | null;
      }>(
        `SELECT id, user_id, expires_at, used_at
         FROM email_tokens
         WHERE token_hash = $1 AND purpose = 'verify_email'`,
        [tokenHash],
      );
      const row = tokenRes.rows[0];
      if (!row || row.used_at !== null || row.expires_at.getTime() <= Date.now()) {
        throw new AppError('VALIDATION_ERROR', 'Verification link is invalid or expired.');
      }

      await deps.pool.query('UPDATE email_tokens SET used_at = now() WHERE id = $1', [row.id]);
      await deps.pool.query(
        'UPDATE users SET email_verified_at = COALESCE(email_verified_at, now()) WHERE id = $1',
        [row.user_id],
      );
      res.status(200).json({ verified: true });
    } catch (err) {
      next(err);
    }
  });

  router.post(
    '/auth/login',
    rateLimitMiddleware(loginIpLimiter, (req) => `login-ip:${req.ip ?? 'unknown'}`),
    async (req, res, next) => {
      try {
        const input = parseBody(loginSchema, req.body);
        const acctLimit = loginAccountLimiter.check(`login-acct:${input.email}`);
        if (!acctLimit.allowed) {
          res.setHeader('Retry-After', String(acctLimit.retryAfterSec));
          throw new AppError('RATE_LIMITED', 'Too many requests. Please try again later.');
        }

        const userRes = await deps.pool.query<{
          id: string;
          email: string;
          display_name: string;
          password_hash: string | null;
          email_verified_at: Date | null;
          disabled_at: Date | null;
        }>(
          `SELECT id, email, display_name, password_hash, email_verified_at, disabled_at
           FROM users WHERE email = $1`,
          [input.email],
        );
        const user = userRes.rows[0];
        const valid = await verifyPassword(user?.password_hash ?? DUMMY_ARGON_HASH, input.password);
        if (!user || !user.password_hash || !valid || user.disabled_at !== null) {
          throw new AppError('UNAUTHENTICATED', 'Invalid email or password.');
        }

        const { rawToken, csrfToken } = await createSessionForUser(
          deps.pool,
          user.id,
          req.ip,
          req.headers['user-agent'],
        );
        setSessionCookies(res, rawToken, csrfToken, deps.isSecureEnv);

        const orgsRes = await withUserTransaction(deps.pool, user.id, async (client) => {
          return client.query<{ org_id: string }>(
            'SELECT org_id FROM memberships WHERE user_id = $1',
            [user.id],
          );
        });
        for (const membership of orgsRes.rows) {
          await withOrgTransaction(deps.pool, membership.org_id, async (client) => {
            await writeAuditLog(client, {
              orgId: membership.org_id,
              actorUserId: user.id,
              action: 'auth.login',
              targetType: 'user',
              targetId: user.id,
              ip: req.ip ?? null,
            });
          });
        }

        res.status(200).json({
          user: {
            id: user.id,
            email: user.email,
            displayName: user.display_name,
            emailVerifiedAt: user.email_verified_at ? user.email_verified_at.toISOString() : null,
          },
          csrfToken,
        });
      } catch (err) {
        next(err);
      }
    },
  );

  router.post('/auth/logout', requireAuth, verifyCsrf, async (req, res, next) => {
    try {
      const sessionId = req.ctx.session?.id;
      if (sessionId) {
        await deps.pool.query('DELETE FROM sessions WHERE id = $1', [sessionId]);
      }
      clearSessionCookies(res, deps.isSecureEnv);
      res.status(200).json({ ok: true });
    } catch (err) {
      next(err);
    }
  });

  router.post(
    '/auth/forgot-password',
    rateLimitMiddleware(resetLimiter, (req) => `forgot:${req.ip ?? 'unknown'}`),
    async (req, res, next) => {
      try {
        const input = parseBody(forgotPasswordSchema, req.body);
        const userRes = await deps.pool.query<{ id: string; disabled_at: Date | null }>(
          'SELECT id, disabled_at FROM users WHERE email = $1',
          [input.email],
        );
        const user = userRes.rows[0];
        if (user && user.disabled_at === null) {
          const rawToken = generateOpaqueToken(32);
          const expiresAt = new Date(Date.now() + RESET_TOKEN_TTL_MS);
          await deps.pool.query(
            `INSERT INTO email_tokens (user_id, purpose, token_hash, expires_at)
             VALUES ($1, 'reset_password', $2, $3)`,
            [user.id, hashToken(rawToken), expiresAt],
          );
          const resetUrl = `${deps.dashboardOrigin}/reset-password?token=${encodeURIComponent(rawToken)}`;
          await deps.emailSender.send({
            to: input.email,
            subject: 'Reset your password',
            text: `Reset your password using this link (expires in 1 hour): ${resetUrl}`,
          });
        }
        res.status(200).json({
          message: 'If an account matches that email, a password reset link has been sent.',
        });
      } catch (err) {
        next(err);
      }
    },
  );

  router.post(
    '/auth/reset-password',
    rateLimitMiddleware(resetLimiter, (req) => `reset:${req.ip ?? 'unknown'}`),
    async (req, res, next) => {
      try {
        const input = parseBody(resetPasswordSchema, req.body);
        const tokenHash = hashToken(input.token);
        const tokenRes = await deps.pool.query<{
          id: string;
          user_id: string;
          expires_at: Date;
          used_at: Date | null;
        }>(
          `SELECT id, user_id, expires_at, used_at
           FROM email_tokens
           WHERE token_hash = $1 AND purpose = 'reset_password'`,
          [tokenHash],
        );
        const row = tokenRes.rows[0];
        if (!row || row.used_at !== null || row.expires_at.getTime() <= Date.now()) {
          throw new AppError('VALIDATION_ERROR', 'Reset link is invalid or expired.');
        }

        const newHash = await hashPassword(input.password);
        const client = await deps.pool.connect();
        try {
          await client.query('BEGIN');
          await client.query('UPDATE email_tokens SET used_at = now() WHERE id = $1', [row.id]);
          await client.query('UPDATE users SET password_hash = $2 WHERE id = $1', [
            row.user_id,
            newHash,
          ]);
          // Invalidate every active session after a password reset (PRD US-01).
          await client.query('DELETE FROM sessions WHERE user_id = $1', [row.user_id]);
          await client.query('COMMIT');
        } catch (err) {
          await client.query('ROLLBACK');
          throw err;
        } finally {
          client.release();
        }

        clearSessionCookies(res, deps.isSecureEnv);
        res.status(200).json({ reset: true });
      } catch (err) {
        next(err);
      }
    },
  );

  router.get('/auth/github', (_req, res, next) => {
    if (!deps.githubOAuth) {
      next(new AppError('NOT_FOUND', 'GitHub sign-in is not configured'));
      return;
    }
    const state = generateOpaqueToken(24);
    res.cookie(OAUTH_STATE_COOKIE, state, {
      httpOnly: true,
      secure: deps.isSecureEnv,
      sameSite: 'lax',
      path: '/api/v1/auth/github/callback',
      maxAge: 10 * 60 * 1000,
    });
    res.redirect(302, deps.githubOAuth.buildAuthorizeUrl(state));
  });

  router.get('/auth/github/callback', async (req, res, next) => {
    try {
      if (!deps.githubOAuth) {
        throw new AppError('NOT_FOUND', 'GitHub sign-in is not configured');
      }
      const code = req.query['code'];
      const state = req.query['state'];
      const cookieState = (req.cookies as Record<string, unknown> | undefined)?.[
        OAUTH_STATE_COOKIE
      ];
      res.clearCookie(OAUTH_STATE_COOKIE, { path: '/api/v1/auth/github/callback' });

      if (
        typeof code !== 'string' ||
        typeof state !== 'string' ||
        typeof cookieState !== 'string' ||
        !timingSafeEqualString(state, cookieState)
      ) {
        throw new AppError('FORBIDDEN', 'Invalid OAuth state parameter');
      }

      const ghUser = await deps.githubOAuth.exchangeCodeForUser(code);
      const userRes = await deps.pool.query<{
        id: string;
        email: string;
        display_name: string;
        email_verified_at: Date | null;
      }>(
        `INSERT INTO users (email, github_user_id, display_name, email_verified_at)
         VALUES ($1, $2, $3, now())
         ON CONFLICT (github_user_id) DO UPDATE SET display_name = EXCLUDED.display_name
         RETURNING id, email, display_name, email_verified_at`,
        [ghUser.email.toLowerCase(), ghUser.githubUserId, ghUser.displayName],
      );
      const user = userRes.rows[0];
      if (!user) {
        throw new AppError('INTERNAL', 'Failed to sign in with GitHub');
      }

      const { rawToken, csrfToken } = await createSessionForUser(
        deps.pool,
        user.id,
        req.ip,
        req.headers['user-agent'],
      );
      setSessionCookies(res, rawToken, csrfToken, deps.isSecureEnv);
      res.redirect(302, `${deps.dashboardOrigin}/`);
    } catch (err) {
      next(err);
    }
  });

  router.get('/me', requireAuth, async (req, res, next) => {
    try {
      const user = req.ctx.session?.user;
      if (!user) {
        throw new AppError('UNAUTHENTICATED', 'Authentication required');
      }
      const memberships = await withUserTransaction(deps.pool, user.id, async (client) => {
        const result = await client.query<{
          org_id: string;
          name: string;
          slug: string;
          role: string;
          deleted_at: Date | null;
        }>(
          `SELECT o.id AS org_id, o.name, o.slug, m.role, o.deleted_at
           FROM memberships m
           JOIN organizations o ON o.id = m.org_id
           WHERE m.user_id = $1 AND o.deleted_at IS NULL
           ORDER BY o.created_at ASC`,
          [user.id],
        );
        return result.rows.map((r) => ({
          orgId: r.org_id,
          name: r.name,
          slug: r.slug,
          role: r.role,
        }));
      });
      res.status(200).json({ user, organizations: memberships });
    } catch (err) {
      next(err);
    }
  });

  return router;
}

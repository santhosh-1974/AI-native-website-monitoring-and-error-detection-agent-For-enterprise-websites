import { randomUUID } from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';
import { ZodError, type z } from 'zod';
import { InvalidIdentifierError, assertUuid, type DbPool } from '@product-name/db';
import { hashToken, timingSafeEqualString } from '@product-name/security';
import { AppError, formatApiError, hasMinRole, type Role } from '@product-name/shared';
import type { Logger } from 'pino';

export const SESSION_COOKIE_NAME = 'pn_session';
export const CSRF_COOKIE_NAME = 'pn_csrf';
export const CSRF_HEADER_NAME = 'x-csrf-token';

export interface AuthUser {
  id: string;
  email: string;
  displayName: string;
  emailVerifiedAt: string | null;
}

export interface SessionInfo {
  id: string;
  user: AuthUser;
}

export interface RequestContext {
  requestId: string;
  session?: SessionInfo | undefined;
}

declare module 'express-serve-static-core' {
  interface Request {
    ctx: RequestContext;
  }
}

export function attachRequestId(req: Request, res: Response, next: NextFunction): void {
  const requestId = randomUUID();
  req.ctx = { requestId };
  res.setHeader('X-Request-Id', requestId);
  next();
}

export function securityHeaders(isSecureEnv: boolean) {
  return (_req: Request, res: Response, next: NextFunction): void => {
    res.setHeader('Content-Security-Policy', "default-src 'none'; frame-ancestors 'none'");
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
    if (isSecureEnv) {
      res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
    }
    next();
  };
}

export function strictCors(allowedOrigin: string) {
  return (req: Request, res: Response, next: NextFunction): void => {
    const origin = req.headers.origin;
    if (origin && origin === allowedOrigin) {
      res.setHeader('Access-Control-Allow-Origin', allowedOrigin);
      res.setHeader('Vary', 'Origin');
      res.setHeader('Access-Control-Allow-Credentials', 'true');
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type, X-CSRF-Token, Idempotency-Key');
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PATCH, DELETE, OPTIONS');
    }
    if (req.method === 'OPTIONS') {
      res.status(origin && origin === allowedOrigin ? 204 : 403).end();
      return;
    }
    next();
  };
}

export function loadSession(pool: DbPool) {
  return async (req: Request, _res: Response, next: NextFunction): Promise<void> => {
    try {
      const rawCookie = (req.cookies as Record<string, unknown> | undefined)?.[SESSION_COOKIE_NAME];
      if (typeof rawCookie !== 'string' || rawCookie.length < 16) {
        next();
        return;
      }

      const tokenHash = hashToken(rawCookie);
      const result = await pool.query<{
        session_id: string;
        user_id: string;
        email: string;
        display_name: string;
        email_verified_at: Date | null;
        disabled_at: Date | null;
        last_seen_at: Date;
        expires_at: Date;
      }>(
        `SELECT s.id AS session_id, u.id AS user_id, u.email, u.display_name,
                u.email_verified_at, u.disabled_at, s.last_seen_at, s.expires_at
         FROM sessions s
         JOIN users u ON u.id = s.user_id
         WHERE s.token_hash = $1`,
        [tokenHash],
      );

      const row = result.rows[0];
      if (!row || row.disabled_at !== null) {
        next();
        return;
      }

      const now = Date.now();
      const idleLimitMs = 14 * 24 * 60 * 60 * 1000;
      if (row.expires_at.getTime() <= now || now - row.last_seen_at.getTime() > idleLimitMs) {
        await pool.query('DELETE FROM sessions WHERE id = $1', [row.session_id]);
        next();
        return;
      }

      await pool.query('UPDATE sessions SET last_seen_at = now() WHERE id = $1', [row.session_id]);

      req.ctx.session = {
        id: row.session_id,
        user: {
          id: row.user_id,
          email: row.email,
          displayName: row.display_name,
          emailVerifiedAt: row.email_verified_at ? row.email_verified_at.toISOString() : null,
        },
      };
      next();
    } catch (err) {
      next(err);
    }
  };
}

export function requireAuth(req: Request, _res: Response, next: NextFunction): void {
  if (!req.ctx.session) {
    next(new AppError('UNAUTHENTICATED', 'Authentication required'));
    return;
  }
  next();
}

export function requireVerifiedUser(req: Request, _res: Response, next: NextFunction): void {
  if (!req.ctx.session) {
    next(new AppError('UNAUTHENTICATED', 'Authentication required'));
    return;
  }
  if (!req.ctx.session.user.emailVerifiedAt) {
    next(new AppError('FORBIDDEN', 'Verify your email address before continuing'));
    return;
  }
  next();
}

const STATE_CHANGING_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

export function verifyCsrf(req: Request, _res: Response, next: NextFunction): void {
  if (!STATE_CHANGING_METHODS.has(req.method) || !req.ctx.session) {
    next();
    return;
  }
  const cookieToken = (req.cookies as Record<string, unknown> | undefined)?.[CSRF_COOKIE_NAME];
  const headerToken = req.headers[CSRF_HEADER_NAME];
  if (
    typeof cookieToken !== 'string' ||
    typeof headerToken !== 'string' ||
    cookieToken.length < 16 ||
    !timingSafeEqualString(cookieToken, headerToken)
  ) {
    next(new AppError('FORBIDDEN', 'Invalid or missing CSRF token'));
    return;
  }
  next();
}

export function parseBody<T extends z.ZodType>(schema: T, body: unknown): z.infer<T> {
  const result = schema.safeParse(body);
  if (!result.success) {
    const details = result.error.issues
      .map((i) => `${i.path.join('.') || 'body'}: ${i.message}`)
      .join('; ');
    throw new AppError('VALIDATION_ERROR', details || 'Invalid request body');
  }
  return result.data;
}

export function parseQuery<T extends z.ZodType>(schema: T, query: unknown): z.infer<T> {
  const result = schema.safeParse(query);
  if (!result.success) {
    const details = result.error.issues
      .map((i) => `${i.path.join('.') || 'query'}: ${i.message}`)
      .join('; ');
    throw new AppError('VALIDATION_ERROR', details || 'Invalid query parameters');
  }
  return result.data;
}

export function assertParamUuid(req: Request, name: string): string {
  const value = req.params[name];
  if (typeof value !== 'string') {
    throw new AppError('VALIDATION_ERROR', `Invalid identifier parameter ${name}`);
  }
  return assertUuid(value, name);
}

export function assertRole(actual: Role, required: Role): void {
  if (!hasMinRole(actual, required)) {
    throw new AppError('FORBIDDEN', 'You do not have permission for this action');
  }
}

export function getPgErrorCode(err: unknown): string | undefined {
  if (typeof err === 'object' && err !== null && 'code' in err) {
    const code = (err as { code?: unknown }).code;
    return typeof code === 'string' ? code : undefined;
  }
  return undefined;
}

export function errorHandler(logger: Logger) {
  return (err: unknown, req: Request, res: Response, _next: NextFunction): void => {
    const requestId = req.ctx.requestId;

    if (err instanceof AppError) {
      res.status(err.status).json(formatApiError(err.code, err.message, requestId, err.subcode));
      return;
    }

    if (err instanceof InvalidIdentifierError) {
      res.status(400).json(formatApiError('VALIDATION_ERROR', err.message, requestId));
      return;
    }

    if (err instanceof ZodError) {
      const message = err.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ');
      res.status(400).json(formatApiError('VALIDATION_ERROR', message, requestId));
      return;
    }

    const pgCode = getPgErrorCode(err);
    if (pgCode === '23505') {
      res.status(409).json(formatApiError('CONFLICT', 'Resource already exists', requestId));
      return;
    }
    if (pgCode === '22P02') {
      res
        .status(400)
        .json(formatApiError('VALIDATION_ERROR', 'Invalid identifier format', requestId));
      return;
    }

    logger.error(
      { requestId, errName: err instanceof Error ? err.name : 'UnknownError' },
      'Unhandled API error',
    );
    res.status(500).json(formatApiError('INTERNAL', 'Internal server error', requestId));
  };
}

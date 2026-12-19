import { Router } from 'express';
import {
  lookupOrgIdForSite,
  withOrgTransaction,
  type DbClient,
  type DbPool,
} from '@product-name/db';
import {
  SsrfBlockedError,
  generateVerificationToken,
  validateSiteBaseUrl,
  type DnsResolver,
} from '@product-name/security';
import {
  AppError,
  createSiteSchema,
  updateSiteSchema,
  verificationMethodSchema,
  type SiteStatus,
} from '@product-name/shared';
import { writeAuditLog } from './audit.js';
import { assertParamUuid, parseBody, requireAuth, verifyCsrf } from './middleware.js';
import { assertMinRole, resolveMembershipRole } from './orgs.js';
import { RateLimiter, rateLimitMiddleware } from './rate-limit.js';
import type { ArtifactStorage } from './storage.js';
import {
  checkDnsTxtVerification,
  checkHttpFileVerification,
  getVerificationDnsName,
  getVerificationHttpPath,
  type DnsTxtResolver,
} from './verification.js';

const VERIFICATION_TTL_MS = 7 * 24 * 60 * 60 * 1000;

export interface VerifiedSiteRecord {
  id: string;
  orgId: string;
  hostname: string;
  baseUrl: string;
  status: SiteStatus;
}

/**
 * Central guard required on EVERY crawl, journey-generation, and run path
 * (server and worker). Throws 409 SITE_NOT_VERIFIED for pending or paused sites.
 */
export async function assertSiteVerified(
  client: DbClient,
  siteId: string,
): Promise<VerifiedSiteRecord> {
  const res = await client.query<{
    id: string;
    org_id: string;
    hostname: string;
    base_url: string;
    status: SiteStatus;
    verified_at: Date | null;
  }>(
    `SELECT id, org_id, hostname, base_url, status, verified_at
     FROM sites WHERE id = $1`,
    [siteId],
  );
  const site = res.rows[0];
  if (!site) {
    throw new AppError('NOT_FOUND', 'Site not found');
  }
  if (site.status !== 'verified' || site.verified_at === null) {
    throw new AppError(
      'CONFLICT',
      'Site domain ownership must be verified and active before running checks.',
      'SITE_NOT_VERIFIED',
    );
  }
  return {
    id: site.id,
    orgId: site.org_id,
    hostname: site.hostname,
    baseUrl: site.base_url,
    status: site.status,
  };
}

export interface SitesRouterDeps {
  pool: DbPool;
  storage: ArtifactStorage;
  dnsTxtResolver?: DnsTxtResolver | undefined;
  dnsResolver?: DnsResolver | undefined;
  fetchImpl?: typeof fetch | undefined;
  verifyLimiter?: RateLimiter | undefined;
}

export function createSitesRouter(deps: SitesRouterDeps): Router {
  const router = Router();
  const verifyLimiter = deps.verifyLimiter ?? new RateLimiter(30, 10 * 60 * 1000);

  router.get('/orgs/:orgId/sites', requireAuth, async (req, res, next) => {
    try {
      const orgId = assertParamUuid(req, 'orgId');
      const userId = req.ctx.session?.user.id ?? '';
      const sites = await withOrgTransaction(deps.pool, orgId, async (client) => {
        const role = await resolveMembershipRole(client, orgId, userId);
        assertMinRole(role, 'viewer');
        const rows = await client.query<{
          id: string;
          name: string;
          base_url: string;
          hostname: string;
          status: SiteStatus;
          verified_at: Date | null;
          created_at: Date;
        }>(
          `SELECT id, name, base_url, hostname, status, verified_at, created_at
           FROM sites WHERE org_id = $1
           ORDER BY created_at DESC`,
          [orgId],
        );
        return rows.rows.map((r) => ({
          id: r.id,
          orgId,
          name: r.name,
          baseUrl: r.base_url,
          hostname: r.hostname,
          status: r.status,
          verifiedAt: r.verified_at ? r.verified_at.toISOString() : null,
          createdAt: r.created_at.toISOString(),
        }));
      });
      res.status(200).json({ sites });
    } catch (err) {
      next(err);
    }
  });

  router.post('/orgs/:orgId/sites', requireAuth, verifyCsrf, async (req, res, next) => {
    try {
      const orgId = assertParamUuid(req, 'orgId');
      const userId = req.ctx.session?.user.id ?? '';
      const input = parseBody(createSiteSchema, req.body);

      let validated: { url: URL; hostname: string };
      try {
        validated = validateSiteBaseUrl(input.baseUrl);
      } catch (err) {
        if (err instanceof SsrfBlockedError) {
          throw new AppError('VALIDATION_ERROR', err.message);
        }
        throw err;
      }

      const site = await withOrgTransaction(deps.pool, orgId, async (client) => {
        const role = await resolveMembershipRole(client, orgId, userId);
        assertMinRole(role, 'admin');
        const inserted = await client.query<{
          id: string;
          name: string;
          base_url: string;
          hostname: string;
          status: SiteStatus;
          created_at: Date;
        }>(
          `INSERT INTO sites (org_id, name, base_url, hostname, status, created_by)
           VALUES ($1, $2, $3, $4, 'pending_verification', $5)
           RETURNING id, name, base_url, hostname, status, created_at`,
          [orgId, input.name, validated.url.origin, validated.hostname, userId],
        );
        const row = inserted.rows[0];
        if (!row) {
          throw new AppError('INTERNAL', 'Failed to create site');
        }
        await writeAuditLog(client, {
          orgId,
          actorUserId: userId,
          action: 'site.created',
          targetType: 'site',
          targetId: row.id,
          metadata: { hostname: row.hostname },
          ip: req.ip ?? null,
        });
        return {
          id: row.id,
          orgId,
          name: row.name,
          baseUrl: row.base_url,
          hostname: row.hostname,
          status: row.status,
          verifiedAt: null,
          createdAt: row.created_at.toISOString(),
        };
      });

      res.status(201).json(site);
    } catch (err) {
      next(err);
    }
  });

  router.get('/sites/:siteId', requireAuth, async (req, res, next) => {
    try {
      const siteId = assertParamUuid(req, 'siteId');
      const userId = req.ctx.session?.user.id ?? '';
      const orgId = await lookupOrgIdForSite(deps.pool, siteId);
      if (!orgId) {
        throw new AppError('NOT_FOUND', 'Site not found');
      }

      const site = await withOrgTransaction(deps.pool, orgId, async (client) => {
        const role = await resolveMembershipRole(client, orgId, userId);
        assertMinRole(role, 'viewer');
        const row = await client.query<{
          id: string;
          name: string;
          base_url: string;
          hostname: string;
          status: SiteStatus;
          verified_at: Date | null;
          created_at: Date;
        }>(
          `SELECT id, name, base_url, hostname, status, verified_at, created_at
           FROM sites WHERE id = $1`,
          [siteId],
        );
        const s = row.rows[0];
        if (!s) {
          throw new AppError('NOT_FOUND', 'Site not found');
        }
        return {
          id: s.id,
          orgId,
          name: s.name,
          baseUrl: s.base_url,
          hostname: s.hostname,
          status: s.status,
          verifiedAt: s.verified_at ? s.verified_at.toISOString() : null,
          createdAt: s.created_at.toISOString(),
        };
      });

      res.status(200).json(site);
    } catch (err) {
      next(err);
    }
  });

  router.patch('/sites/:siteId', requireAuth, verifyCsrf, async (req, res, next) => {
    try {
      const siteId = assertParamUuid(req, 'siteId');
      const userId = req.ctx.session?.user.id ?? '';
      const input = parseBody(updateSiteSchema, req.body);
      const orgId = await lookupOrgIdForSite(deps.pool, siteId);
      if (!orgId) {
        throw new AppError('NOT_FOUND', 'Site not found');
      }

      const updated = await withOrgTransaction(deps.pool, orgId, async (client) => {
        const role = await resolveMembershipRole(client, orgId, userId);
        assertMinRole(role, 'admin');
        const currentRes = await client.query<{
          name: string;
          status: SiteStatus;
          verified_at: Date | null;
        }>('SELECT name, status, verified_at FROM sites WHERE id = $1', [siteId]);
        const current = currentRes.rows[0];
        if (!current) {
          throw new AppError('NOT_FOUND', 'Site not found');
        }
        if (input.status !== undefined && current.verified_at === null) {
          throw new AppError(
            'CONFLICT',
            'Cannot change status before domain verification completes.',
            'SITE_NOT_VERIFIED',
          );
        }
        const nextName = input.name ?? current.name;
        const nextStatus = input.status ?? current.status;
        const rowRes = await client.query<{
          id: string;
          name: string;
          base_url: string;
          hostname: string;
          status: SiteStatus;
          verified_at: Date | null;
        }>(
          `UPDATE sites SET name = $2, status = $3 WHERE id = $1
           RETURNING id, name, base_url, hostname, status, verified_at`,
          [siteId, nextName, nextStatus],
        );
        const row = rowRes.rows[0];
        if (!row) {
          throw new AppError('NOT_FOUND', 'Site not found');
        }
        await writeAuditLog(client, {
          orgId,
          actorUserId: userId,
          action: nextStatus === 'paused' ? 'site.paused' : 'site.updated',
          targetType: 'site',
          targetId: siteId,
          metadata: { status: nextStatus },
          ip: req.ip ?? null,
        });
        return {
          id: row.id,
          orgId,
          name: row.name,
          baseUrl: row.base_url,
          hostname: row.hostname,
          status: row.status,
          verifiedAt: row.verified_at ? row.verified_at.toISOString() : null,
        };
      });

      res.status(200).json(updated);
    } catch (err) {
      next(err);
    }
  });

  router.delete('/sites/:siteId', requireAuth, verifyCsrf, async (req, res, next) => {
    try {
      const siteId = assertParamUuid(req, 'siteId');
      const userId = req.ctx.session?.user.id ?? '';
      const orgId = await lookupOrgIdForSite(deps.pool, siteId);
      if (!orgId) {
        throw new AppError('NOT_FOUND', 'Site not found');
      }

      await withOrgTransaction(deps.pool, orgId, async (client) => {
        const role = await resolveMembershipRole(client, orgId, userId);
        assertMinRole(role, 'admin');
        const deleted = await client.query<{ hostname: string }>(
          'DELETE FROM sites WHERE id = $1 RETURNING hostname',
          [siteId],
        );
        const row = deleted.rows[0];
        if (!row) {
          throw new AppError('NOT_FOUND', 'Site not found');
        }
        await writeAuditLog(client, {
          orgId,
          actorUserId: userId,
          action: 'site.deleted',
          targetType: 'site',
          targetId: siteId,
          metadata: { hostname: row.hostname },
          ip: req.ip ?? null,
        });
      });

      await deps.storage.deleteByPrefix(`orgs/${orgId}/sites/${siteId}`);
      res.status(204).end();
    } catch (err) {
      next(err);
    }
  });

  router.post('/sites/:siteId/verification', requireAuth, verifyCsrf, async (req, res, next) => {
    try {
      const siteId = assertParamUuid(req, 'siteId');
      const userId = req.ctx.session?.user.id ?? '';
      const input = parseBody(verificationMethodSchema, req.body);
      const orgId = await lookupOrgIdForSite(deps.pool, siteId);
      if (!orgId) {
        throw new AppError('NOT_FOUND', 'Site not found');
      }

      const token = generateVerificationToken();
      const expiresAt = new Date(Date.now() + VERIFICATION_TTL_MS);

      const challenge = await withOrgTransaction(deps.pool, orgId, async (client) => {
        const role = await resolveMembershipRole(client, orgId, userId);
        assertMinRole(role, 'admin');
        const siteRes = await client.query<{ hostname: string }>(
          'SELECT hostname FROM sites WHERE id = $1',
          [siteId],
        );
        const site = siteRes.rows[0];
        if (!site) {
          throw new AppError('NOT_FOUND', 'Site not found');
        }
        const inserted = await client.query<{ id: string }>(
          `INSERT INTO site_verifications (org_id, site_id, method, token, expires_at)
           VALUES ($1, $2, $3, $4, $5)
           RETURNING id`,
          [orgId, siteId, input.method, token, expiresAt],
        );
        return {
          id: inserted.rows[0]?.id ?? '',
          siteId,
          method: input.method,
          token,
          expiresAt: expiresAt.toISOString(),
          instructions:
            input.method === 'dns_txt'
              ? {
                  type: 'TXT',
                  name: getVerificationDnsName(site.hostname),
                  value: token,
                }
              : {
                  url: `https://${site.hostname}${getVerificationHttpPath()}`,
                  content: token,
                },
        };
      });

      res.status(201).json(challenge);
    } catch (err) {
      next(err);
    }
  });

  router.post(
    '/sites/:siteId/verification/check',
    requireAuth,
    verifyCsrf,
    rateLimitMiddleware(verifyLimiter, (req) => `verify:${req.ctx.session?.user.id ?? 'anon'}`),
    async (req, res, next) => {
      try {
        const siteId = assertParamUuid(req, 'siteId');
        const userId = req.ctx.session?.user.id ?? '';
        const orgId = await lookupOrgIdForSite(deps.pool, siteId);
        if (!orgId) {
          throw new AppError('NOT_FOUND', 'Site not found');
        }

        const pending = await withOrgTransaction(deps.pool, orgId, async (client) => {
          const role = await resolveMembershipRole(client, orgId, userId);
          assertMinRole(role, 'admin');
          const verRes = await client.query<{
            id: string;
            method: 'dns_txt' | 'http_file';
            token: string;
            expires_at: Date;
            hostname: string;
          }>(
            `SELECT v.id, v.method, v.token, v.expires_at, s.hostname
             FROM site_verifications v
             JOIN sites s ON s.id = v.site_id
             WHERE v.site_id = $1
             ORDER BY v.created_at DESC
             LIMIT 1`,
            [siteId],
          );
          const row = verRes.rows[0];
          if (!row) {
            throw new AppError('VALIDATION_ERROR', 'Generate a verification record first.');
          }
          if (row.expires_at.getTime() <= Date.now()) {
            throw new AppError(
              'VALIDATION_ERROR',
              'Verification token has expired. Generate a new record.',
            );
          }
          return row;
        });

        const matched =
          pending.method === 'dns_txt'
            ? await checkDnsTxtVerification(pending.hostname, pending.token, deps.dnsTxtResolver)
            : await checkHttpFileVerification(pending.hostname, pending.token, {
                resolver: deps.dnsResolver,
                fetchImpl: deps.fetchImpl,
              });

        await withOrgTransaction(deps.pool, orgId, async (client) => {
          await client.query(
            `UPDATE site_verifications
             SET last_checked_at = now(), verified_at = CASE WHEN $2 THEN now() ELSE verified_at END
             WHERE id = $1`,
            [pending.id, matched],
          );
          if (matched) {
            await client.query(
              `UPDATE sites
               SET status = 'verified', verified_at = COALESCE(verified_at, now())
               WHERE id = $1`,
              [siteId],
            );
            await writeAuditLog(client, {
              orgId,
              actorUserId: userId,
              action: 'site.verified',
              targetType: 'site',
              targetId: siteId,
              metadata: { method: pending.method },
              ip: req.ip ?? null,
            });
          }
        });

        res.status(200).json({
          verified: matched,
          status: matched ? 'verified' : 'pending_verification',
          message: matched
            ? 'Domain ownership verified.'
            : 'We did not find the record yet. DNS changes can take time to appear.',
        });
      } catch (err) {
        next(err);
      }
    },
  );

  return router;
}

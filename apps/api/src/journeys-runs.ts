import { Router } from 'express';
import {
  lookupOrgIdForArtifact,
  lookupOrgIdForJourney,
  lookupOrgIdForJourneyVersion,
  lookupOrgIdForRun,
  lookupOrgIdForSite,
  withOrgTransaction,
  type DbPool,
} from '@product-name/db';
import {
  crawlVerifiedSite,
  generateJourneys,
  validateSameHostnameSteps,
  type LlmProvider,
} from '@product-name/agent';
import { encryptSecret, type DnsResolver } from '@product-name/security';
import {
  AppError,
  createJourneySchema,
  createJourneyVersionSchema,
  createSiteCredentialSchema,
  cursorPaginationSchema,
  triggerRunSchema,
  updateJourneySchema,
  type JourneyStatus,
  type JourneyStep,
  type RunStatus,
} from '@product-name/shared';
import { z } from 'zod';
import { writeAuditLog } from './audit.js';
import { assertParamUuid, parseBody, parseQuery, requireAuth, verifyCsrf } from './middleware.js';
import { assertMinRole, resolveMembershipRole } from './orgs.js';
import { assertSiteVerified } from './sites.js';
import type { ArtifactStorage, LocalArtifactStorage } from './storage.js';

export interface RunQueue {
  enqueueRun(runId: string): Promise<void>;
}

export class MemoryRunQueue implements RunQueue {
  public readonly enqueued: string[] = [];

  public enqueueRun(runId: string): Promise<void> {
    if (!this.enqueued.includes(runId)) {
      this.enqueued.push(runId);
    }
    return Promise.resolve();
  }
}

const generateRequestSchema = z.strictObject({
  goal: z.string().trim().max(400).optional(),
});

export interface JourneysRunsDeps {
  pool: DbPool;
  storage: ArtifactStorage;
  runQueue: RunQueue;
  masterKey: Buffer;
  masterKeyVersion: number;
  llmProvider?: LlmProvider | undefined;
  crawlerUserAgent?: string | undefined;
  dnsResolver?: DnsResolver | undefined;
  fetchImpl?: typeof fetch | undefined;
}

export function createJourneysRunsRouter(deps: JourneysRunsDeps): Router {
  const router = Router();

  router.get('/sites/:siteId/credentials', requireAuth, async (req, res, next) => {
    try {
      const siteId = assertParamUuid(req, 'siteId');
      const userId = req.ctx.session?.user.id ?? '';
      const orgId = await lookupOrgIdForSite(deps.pool, siteId);
      if (!orgId) throw new AppError('NOT_FOUND', 'Site not found');

      const labels = await withOrgTransaction(deps.pool, orgId, async (client) => {
        const role = await resolveMembershipRole(client, orgId, userId);
        assertMinRole(role, 'admin');
        const rows = await client.query<{ id: string; label: string; created_at: Date }>(
          'SELECT id, label, created_at FROM site_credentials WHERE site_id = $1 ORDER BY label ASC',
          [siteId],
        );
        return rows.rows.map((r) => ({
          id: r.id,
          label: r.label,
          createdAt: r.created_at.toISOString(),
        }));
      });
      res.status(200).json({ credentials: labels });
    } catch (err) {
      next(err);
    }
  });

  router.post('/sites/:siteId/credentials', requireAuth, verifyCsrf, async (req, res, next) => {
    try {
      const siteId = assertParamUuid(req, 'siteId');
      const userId = req.ctx.session?.user.id ?? '';
      const input = parseBody(createSiteCredentialSchema, req.body);
      const orgId = await lookupOrgIdForSite(deps.pool, siteId);
      if (!orgId) throw new AppError('NOT_FOUND', 'Site not found');

      const envelope = encryptSecret(input.value, deps.masterKey, deps.masterKeyVersion);
      const saved = await withOrgTransaction(deps.pool, orgId, async (client) => {
        const role = await resolveMembershipRole(client, orgId, userId);
        assertMinRole(role, 'admin');
        const rowRes = await client.query<{ id: string; label: string; created_at: Date }>(
          `INSERT INTO site_credentials (org_id, site_id, label, ciphertext, nonce, wrapped_key, key_version, created_by)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
           ON CONFLICT (site_id, label) DO UPDATE
             SET ciphertext = EXCLUDED.ciphertext,
                 nonce = EXCLUDED.nonce,
                 wrapped_key = EXCLUDED.wrapped_key,
                 key_version = EXCLUDED.key_version
           RETURNING id, label, created_at`,
          [
            orgId,
            siteId,
            input.label,
            envelope.ciphertext,
            envelope.nonce,
            envelope.wrappedKey,
            envelope.keyVersion,
            userId,
          ],
        );
        const row = rowRes.rows[0];
        if (!row) throw new AppError('INTERNAL', 'Failed to save credential');
        await writeAuditLog(client, {
          orgId,
          actorUserId: userId,
          action: 'credential.saved',
          targetType: 'site_credential',
          targetId: row.id,
          metadata: { label: row.label },
          ip: req.ip ?? null,
        });
        return { id: row.id, label: row.label, saved: true };
      });
      res.status(201).json(saved);
    } catch (err) {
      next(err);
    }
  });

  router.delete(
    '/sites/:siteId/credentials/:credentialId',
    requireAuth,
    verifyCsrf,
    async (req, res, next) => {
      try {
        const siteId = assertParamUuid(req, 'siteId');
        const credentialId = assertParamUuid(req, 'credentialId');
        const userId = req.ctx.session?.user.id ?? '';
        const orgId = await lookupOrgIdForSite(deps.pool, siteId);
        if (!orgId) throw new AppError('NOT_FOUND', 'Site not found');

        await withOrgTransaction(deps.pool, orgId, async (client) => {
          const role = await resolveMembershipRole(client, orgId, userId);
          assertMinRole(role, 'admin');
          const del = await client.query<{ label: string }>(
            'DELETE FROM site_credentials WHERE id = $1 AND site_id = $2 RETURNING label',
            [credentialId, siteId],
          );
          const row = del.rows[0];
          if (!row) throw new AppError('NOT_FOUND', 'Credential not found');
          await writeAuditLog(client, {
            orgId,
            actorUserId: userId,
            action: 'credential.deleted',
            targetType: 'site_credential',
            targetId: credentialId,
            metadata: { label: row.label },
            ip: req.ip ?? null,
          });
        });
        res.status(204).end();
      } catch (err) {
        next(err);
      }
    },
  );

  router.post(
    '/sites/:siteId/journeys/generate',
    requireAuth,
    verifyCsrf,
    async (req, res, next) => {
      try {
        const siteId = assertParamUuid(req, 'siteId');
        const userId = req.ctx.session?.user.id ?? '';
        const input = parseBody(generateRequestSchema, req.body);
        const orgId = await lookupOrgIdForSite(deps.pool, siteId);
        if (!orgId) throw new AppError('NOT_FOUND', 'Site not found');

        const site = await withOrgTransaction(deps.pool, orgId, async (client) => {
          const role = await resolveMembershipRole(client, orgId, userId);
          assertMinRole(role, 'member');
          return assertSiteVerified(client, siteId);
        });

        if (!deps.llmProvider) {
          throw new AppError('INTERNAL', 'AI journey generation is not configured.');
        }

        const pages = await crawlVerifiedSite({
          baseUrl: site.baseUrl,
          hostname: site.hostname,
          maxPages: 10,
          userAgent: deps.crawlerUserAgent ?? 'PRODUCT_NAME-Bot/0.1',
          ...(deps.dnsResolver ? { resolver: deps.dnsResolver } : {}),
          ...(deps.fetchImpl ? { fetchImpl: deps.fetchImpl } : {}),
        });
        const proposals = await generateJourneys(
          site.hostname,
          pages,
          input.goal,
          deps.llmProvider,
        );
        res.status(200).json({ pagesCrawled: pages.length, proposals });
      } catch (err) {
        next(err);
      }
    },
  );

  router.get('/sites/:siteId/journeys', requireAuth, async (req, res, next) => {
    try {
      const siteId = assertParamUuid(req, 'siteId');
      const userId = req.ctx.session?.user.id ?? '';
      const orgId = await lookupOrgIdForSite(deps.pool, siteId);
      if (!orgId) throw new AppError('NOT_FOUND', 'Site not found');

      const journeys = await withOrgTransaction(deps.pool, orgId, async (client) => {
        const role = await resolveMembershipRole(client, orgId, userId);
        assertMinRole(role, 'viewer');
        const rows = await client.query<{
          id: string;
          name: string;
          description: string | null;
          status: JourneyStatus;
          current_version_id: string | null;
          schedule_minutes: number | null;
          created_at: Date;
        }>(
          `SELECT id, name, description, status, current_version_id, schedule_minutes, created_at
           FROM journeys WHERE site_id = $1 ORDER BY created_at DESC`,
          [siteId],
        );
        return rows.rows.map((r) => ({
          id: r.id,
          siteId,
          name: r.name,
          description: r.description,
          status: r.status,
          currentVersionId: r.current_version_id,
          scheduleMinutes: r.schedule_minutes,
          createdAt: r.created_at.toISOString(),
        }));
      });
      res.status(200).json({ journeys });
    } catch (err) {
      next(err);
    }
  });

  router.post('/sites/:siteId/journeys', requireAuth, verifyCsrf, async (req, res, next) => {
    try {
      const siteId = assertParamUuid(req, 'siteId');
      const userId = req.ctx.session?.user.id ?? '';
      const input = parseBody(createJourneySchema, req.body);
      const orgId = await lookupOrgIdForSite(deps.pool, siteId);
      if (!orgId) throw new AppError('NOT_FOUND', 'Site not found');

      const created = await withOrgTransaction(deps.pool, orgId, async (client) => {
        const role = await resolveMembershipRole(client, orgId, userId);
        assertMinRole(role, 'member');
        const siteRes = await client.query<{ hostname: string }>(
          'SELECT hostname FROM sites WHERE id = $1',
          [siteId],
        );
        const site = siteRes.rows[0];
        if (!site) throw new AppError('NOT_FOUND', 'Site not found');
        try {
          validateSameHostnameSteps(input.steps, site.hostname);
        } catch (err) {
          throw new AppError(
            'VALIDATION_ERROR',
            err instanceof Error ? err.message : 'Invalid journey step URL',
          );
        }

        const jRes = await client.query<{ id: string }>(
          `INSERT INTO journeys (org_id, site_id, name, description, status, created_by)
           VALUES ($1, $2, $3, $4, 'draft', $5)
           RETURNING id`,
          [orgId, siteId, input.name, input.description ?? null, userId],
        );
        const journeyId = jRes.rows[0]?.id ?? '';
        const vRes = await client.query<{ id: string }>(
          `INSERT INTO journey_versions (org_id, journey_id, version, steps, source, created_by)
           VALUES ($1, $2, 1, $3::jsonb, $4, $5)
           RETURNING id`,
          [orgId, journeyId, JSON.stringify(input.steps), input.source, userId],
        );
        return {
          id: journeyId,
          siteId,
          name: input.name,
          status: 'draft' as const,
          latestVersionId: vRes.rows[0]?.id ?? '',
        };
      });
      res.status(201).json(created);
    } catch (err) {
      next(err);
    }
  });

  router.get('/journeys/:journeyId', requireAuth, async (req, res, next) => {
    try {
      const journeyId = assertParamUuid(req, 'journeyId');
      const userId = req.ctx.session?.user.id ?? '';
      const orgId = await lookupOrgIdForJourney(deps.pool, journeyId);
      if (!orgId) throw new AppError('NOT_FOUND', 'Journey not found');

      const data = await withOrgTransaction(deps.pool, orgId, async (client) => {
        const role = await resolveMembershipRole(client, orgId, userId);
        assertMinRole(role, 'viewer');
        const jRes = await client.query<{
          id: string;
          site_id: string;
          name: string;
          description: string | null;
          status: JourneyStatus;
          current_version_id: string | null;
          schedule_minutes: number | null;
        }>(
          `SELECT id, site_id, name, description, status, current_version_id, schedule_minutes
           FROM journeys WHERE id = $1`,
          [journeyId],
        );
        const j = jRes.rows[0];
        if (!j) throw new AppError('NOT_FOUND', 'Journey not found');
        const versions = await client.query<{
          id: string;
          version: number;
          steps: JourneyStep[];
          source: string;
          approved_at: Date | null;
          created_at: Date;
        }>(
          `SELECT id, version, steps, source, approved_at, created_at
           FROM journey_versions WHERE journey_id = $1 ORDER BY version DESC`,
          [journeyId],
        );
        return {
          id: j.id,
          siteId: j.site_id,
          name: j.name,
          description: j.description,
          status: j.status,
          currentVersionId: j.current_version_id,
          scheduleMinutes: j.schedule_minutes,
          versions: versions.rows.map((v) => ({
            id: v.id,
            version: v.version,
            steps: v.steps,
            source: v.source,
            approvedAt: v.approved_at ? v.approved_at.toISOString() : null,
            createdAt: v.created_at.toISOString(),
          })),
        };
      });
      res.status(200).json(data);
    } catch (err) {
      next(err);
    }
  });

  router.patch('/journeys/:journeyId', requireAuth, verifyCsrf, async (req, res, next) => {
    try {
      const journeyId = assertParamUuid(req, 'journeyId');
      const userId = req.ctx.session?.user.id ?? '';
      const input = parseBody(updateJourneySchema, req.body);
      const orgId = await lookupOrgIdForJourney(deps.pool, journeyId);
      if (!orgId) throw new AppError('NOT_FOUND', 'Journey not found');

      const updated = await withOrgTransaction(deps.pool, orgId, async (client) => {
        const role = await resolveMembershipRole(client, orgId, userId);
        assertMinRole(role, 'member');
        const curRes = await client.query<{
          name: string;
          description: string | null;
          status: JourneyStatus;
          schedule_minutes: number | null;
        }>('SELECT name, description, status, schedule_minutes FROM journeys WHERE id = $1', [
          journeyId,
        ]);
        const cur = curRes.rows[0];
        if (!cur) throw new AppError('NOT_FOUND', 'Journey not found');
        const rowRes = await client.query<{
          id: string;
          name: string;
          description: string | null;
          status: JourneyStatus;
          schedule_minutes: number | null;
        }>(
          `UPDATE journeys
           SET name = $2, description = $3, status = $4, schedule_minutes = $5
           WHERE id = $1
           RETURNING id, name, description, status, schedule_minutes`,
          [
            journeyId,
            input.name ?? cur.name,
            input.description !== undefined ? input.description : cur.description,
            input.status ?? cur.status,
            input.scheduleMinutes !== undefined ? input.scheduleMinutes : cur.schedule_minutes,
          ],
        );
        return rowRes.rows[0];
      });
      res.status(200).json(updated);
    } catch (err) {
      next(err);
    }
  });

  router.post('/journeys/:journeyId/versions', requireAuth, verifyCsrf, async (req, res, next) => {
    try {
      const journeyId = assertParamUuid(req, 'journeyId');
      const userId = req.ctx.session?.user.id ?? '';
      const input = parseBody(createJourneyVersionSchema, req.body);
      const orgId = await lookupOrgIdForJourney(deps.pool, journeyId);
      if (!orgId) throw new AppError('NOT_FOUND', 'Journey not found');

      const created = await withOrgTransaction(deps.pool, orgId, async (client) => {
        const role = await resolveMembershipRole(client, orgId, userId);
        assertMinRole(role, 'member');
        const meta = await client.query<{ hostname: string }>(
          `SELECT s.hostname FROM journeys j JOIN sites s ON s.id = j.site_id WHERE j.id = $1`,
          [journeyId],
        );
        const hostname = meta.rows[0]?.hostname;
        if (!hostname) throw new AppError('NOT_FOUND', 'Journey not found');
        try {
          validateSameHostnameSteps(input.steps, hostname);
        } catch (err) {
          throw new AppError(
            'VALIDATION_ERROR',
            err instanceof Error ? err.message : 'Invalid step URL',
          );
        }
        const maxRes = await client.query<{ max_ver: number }>(
          'SELECT COALESCE(MAX(version), 0) AS max_ver FROM journey_versions WHERE journey_id = $1',
          [journeyId],
        );
        const nextVer = (maxRes.rows[0]?.max_ver ?? 0) + 1;
        const vRes = await client.query<{ id: string }>(
          `INSERT INTO journey_versions (org_id, journey_id, version, steps, source, created_by)
           VALUES ($1, $2, $3, $4::jsonb, $5, $6)
           RETURNING id`,
          [orgId, journeyId, nextVer, JSON.stringify(input.steps), input.source, userId],
        );
        return { id: vRes.rows[0]?.id ?? '', journeyId, version: nextVer };
      });
      res.status(201).json(created);
    } catch (err) {
      next(err);
    }
  });

  router.post(
    '/journey-versions/:versionId/approve',
    requireAuth,
    verifyCsrf,
    async (req, res, next) => {
      try {
        const versionId = assertParamUuid(req, 'versionId');
        const userId = req.ctx.session?.user.id ?? '';
        const orgId = await lookupOrgIdForJourneyVersion(deps.pool, versionId);
        if (!orgId) throw new AppError('NOT_FOUND', 'Journey version not found');

        const approved = await withOrgTransaction(deps.pool, orgId, async (client) => {
          const role = await resolveMembershipRole(client, orgId, userId);
          // Decision D-09: journey version approval is admin and owner only.
          assertMinRole(role, 'admin');
          const verRes = await client.query<{ journey_id: string; approved_at: Date | null }>(
            'SELECT journey_id, approved_at FROM journey_versions WHERE id = $1',
            [versionId],
          );
          const ver = verRes.rows[0];
          if (!ver) throw new AppError('NOT_FOUND', 'Journey version not found');
          await client.query(
            `UPDATE journey_versions
             SET approved_by = COALESCE(approved_by, $2), approved_at = COALESCE(approved_at, now())
             WHERE id = $1`,
            [versionId, userId],
          );
          await client.query(
            `UPDATE journeys SET current_version_id = $2, status = 'active' WHERE id = $1`,
            [ver.journey_id, versionId],
          );
          await writeAuditLog(client, {
            orgId,
            actorUserId: userId,
            action: 'journey.approved',
            targetType: 'journey_version',
            targetId: versionId,
            metadata: { journeyId: ver.journey_id },
            ip: req.ip ?? null,
          });
          return { id: versionId, journeyId: ver.journey_id, status: 'active' };
        });
        res.status(200).json(approved);
      } catch (err) {
        next(err);
      }
    },
  );

  router.post('/journeys/:journeyId/runs', requireAuth, verifyCsrf, async (req, res, next) => {
    try {
      const journeyId = assertParamUuid(req, 'journeyId');
      const userId = req.ctx.session?.user.id ?? '';
      const input = parseBody(triggerRunSchema, req.body ?? {});
      const headerKey = req.headers['idempotency-key'];
      const idempotencyKey =
        input.idempotencyKey ?? (typeof headerKey === 'string' && headerKey ? headerKey : null);

      const orgId = await lookupOrgIdForJourney(deps.pool, journeyId);
      if (!orgId) throw new AppError('NOT_FOUND', 'Journey not found');

      const created = await withOrgTransaction(deps.pool, orgId, async (client) => {
        const role = await resolveMembershipRole(client, orgId, userId);
        assertMinRole(role, 'member');
        const jRes = await client.query<{
          site_id: string;
          current_version_id: string | null;
          status: JourneyStatus;
        }>('SELECT site_id, current_version_id, status FROM journeys WHERE id = $1', [journeyId]);
        const j = jRes.rows[0];
        if (!j) throw new AppError('NOT_FOUND', 'Journey not found');
        await assertSiteVerified(client, j.site_id);
        if (!j.current_version_id || j.status === 'archived') {
          throw new AppError('CONFLICT', 'Approve a journey version before running.');
        }

        if (idempotencyKey) {
          const existing = await client.query<{ id: string; status: RunStatus }>(
            'SELECT id, status FROM runs WHERE org_id = $1 AND idempotency_key = $2',
            [orgId, idempotencyKey],
          );
          if (existing.rows[0]) {
            return { id: existing.rows[0].id, status: existing.rows[0].status, deduplicated: true };
          }
        }

        // Duplicate click within 5 seconds does not create a second run (PRD US-06).
        const recent = await client.query<{ id: string; status: RunStatus }>(
          `SELECT id, status FROM runs
           WHERE journey_id = $1 AND trigger = 'manual'
             AND queued_at > now() - interval '5 seconds'
           ORDER BY queued_at DESC LIMIT 1`,
          [journeyId],
        );
        if (recent.rows[0]) {
          return { id: recent.rows[0].id, status: recent.rows[0].status, deduplicated: true };
        }

        const inserted = await client.query<{ id: string; status: RunStatus }>(
          `INSERT INTO runs (org_id, site_id, journey_id, journey_version_id, trigger, triggered_by, status, idempotency_key)
           VALUES ($1, $2, $3, $4, 'manual', $5, 'queued', $6)
           RETURNING id, status`,
          [orgId, j.site_id, journeyId, j.current_version_id, userId, idempotencyKey],
        );
        const row = inserted.rows[0];
        if (!row) throw new AppError('INTERNAL', 'Failed to create run');
        return { id: row.id, status: row.status, deduplicated: false };
      });

      if (!created.deduplicated) {
        await deps.runQueue.enqueueRun(created.id);
      }
      res.status(created.deduplicated ? 200 : 201).json(created);
    } catch (err) {
      next(err);
    }
  });

  router.get('/sites/:siteId/runs', requireAuth, async (req, res, next) => {
    try {
      const siteId = assertParamUuid(req, 'siteId');
      const userId = req.ctx.session?.user.id ?? '';
      const query = parseQuery(cursorPaginationSchema, req.query);
      const orgId = await lookupOrgIdForSite(deps.pool, siteId);
      if (!orgId) throw new AppError('NOT_FOUND', 'Site not found');

      const data = await withOrgTransaction(deps.pool, orgId, async (client) => {
        const role = await resolveMembershipRole(client, orgId, userId);
        assertMinRole(role, 'viewer');
        const rows = await client.query<{
          id: string;
          journey_id: string;
          trigger: string;
          status: RunStatus;
          flaky: boolean;
          duration_ms: number | null;
          queued_at: Date;
        }>(
          `SELECT id, journey_id, trigger, status, flaky, duration_ms, queued_at
           FROM runs WHERE site_id = $1
           ORDER BY queued_at DESC
           LIMIT $2`,
          [siteId, query.limit],
        );
        return {
          items: rows.rows.map((r) => ({
            id: r.id,
            journeyId: r.journey_id,
            trigger: r.trigger,
            status: r.status,
            flaky: r.flaky,
            durationMs: r.duration_ms,
            queuedAt: r.queued_at.toISOString(),
          })),
        };
      });
      res.status(200).json(data);
    } catch (err) {
      next(err);
    }
  });

  router.get('/runs/:runId', requireAuth, async (req, res, next) => {
    try {
      const runId = assertParamUuid(req, 'runId');
      const userId = req.ctx.session?.user.id ?? '';
      const orgId = await lookupOrgIdForRun(deps.pool, runId);
      if (!orgId) throw new AppError('NOT_FOUND', 'Run not found');

      const detail = await withOrgTransaction(deps.pool, orgId, async (client) => {
        const role = await resolveMembershipRole(client, orgId, userId);
        assertMinRole(role, 'viewer');
        const rRes = await client.query<{
          id: string;
          site_id: string;
          journey_id: string;
          trigger: string;
          status: RunStatus;
          attempt: number;
          flaky: boolean;
          error_message: string | null;
          duration_ms: number | null;
          queued_at: Date;
          started_at: Date | null;
          finished_at: Date | null;
        }>('SELECT * FROM runs WHERE id = $1', [runId]);
        const r = rRes.rows[0];
        if (!r) throw new AppError('NOT_FOUND', 'Run not found');
        const steps = await client.query(
          'SELECT id, step_index, action, description, status, duration_ms, detail FROM run_steps WHERE run_id = $1 ORDER BY step_index ASC',
          [runId],
        );
        const artifacts = await client.query<{
          id: string;
          kind: string;
          content_type: string;
          size_bytes: string;
        }>('SELECT id, kind, content_type, size_bytes::text FROM artifacts WHERE run_id = $1', [
          runId,
        ]);
        return {
          id: r.id,
          siteId: r.site_id,
          journeyId: r.journey_id,
          trigger: r.trigger,
          status: r.status,
          attempt: r.attempt,
          flaky: r.flaky,
          errorMessage: r.error_message,
          durationMs: r.duration_ms,
          queuedAt: r.queued_at.toISOString(),
          startedAt: r.started_at ? r.started_at.toISOString() : null,
          finishedAt: r.finished_at ? r.finished_at.toISOString() : null,
          steps: steps.rows,
          artifacts: artifacts.rows,
        };
      });
      res.status(200).json(detail);
    } catch (err) {
      next(err);
    }
  });

  router.post('/artifacts/:artifactId/link', requireAuth, verifyCsrf, async (req, res, next) => {
    try {
      const artifactId = assertParamUuid(req, 'artifactId');
      const userId = req.ctx.session?.user.id ?? '';
      const orgId = await lookupOrgIdForArtifact(deps.pool, artifactId);
      if (!orgId) throw new AppError('NOT_FOUND', 'Artifact not found');

      const artifact = await withOrgTransaction(deps.pool, orgId, async (client) => {
        const role = await resolveMembershipRole(client, orgId, userId);
        assertMinRole(role, 'viewer');
        const aRes = await client.query<{
          kind: 'screenshot' | 'trace' | 'har';
          storage_key: string;
          expires_at: Date;
        }>('SELECT kind, storage_key, expires_at FROM artifacts WHERE id = $1', [artifactId]);
        const row = aRes.rows[0];
        if (!row || row.expires_at.getTime() <= Date.now()) {
          throw new AppError('NOT_FOUND', 'Artifact not found');
        }
        // Decision D-09: viewers see screenshots only; trace and HAR require member+.
        if (row.kind !== 'screenshot') {
          assertMinRole(role, 'member');
        }
        return row;
      });

      const url = await deps.storage.createSignedDownloadUrl(artifact.storage_key, 300);
      res.status(200).json({ url, expiresInSeconds: 300, kind: artifact.kind });
    } catch (err) {
      next(err);
    }
  });

  router.get('/artifacts/download', async (req, res, next) => {
    try {
      const key = req.query['key'];
      const expires = req.query['expires'];
      const sig = req.query['sig'];
      if (typeof key !== 'string' || typeof expires !== 'string' || typeof sig !== 'string') {
        throw new AppError('FORBIDDEN', 'Invalid artifact link');
      }
      const verifier = deps.storage as Partial<LocalArtifactStorage>;
      if (typeof verifier.verifySignedDownload !== 'function') {
        throw new AppError('NOT_FOUND', 'Artifact download endpoint unavailable');
      }
      if (!verifier.verifySignedDownload(key, expires, sig)) {
        throw new AppError('FORBIDDEN', 'Artifact link is invalid or expired');
      }
      const data = await deps.storage.getObject(key);
      if (!data) throw new AppError('NOT_FOUND', 'Artifact not found');
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.status(200).send(data);
    } catch (err) {
      next(err);
    }
  });

  return router;
}

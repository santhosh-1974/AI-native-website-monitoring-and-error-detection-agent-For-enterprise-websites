import { Router } from 'express';
import {
  lookupOrgIdForFinding,
  lookupOrgIdForSite,
  withOrgTransaction,
  type DbPool,
} from '@product-name/db';
import {
  BudgetExceededError,
  CircuitOpenError,
  OrgDailyTokenBudget,
  SimpleCircuitBreaker,
  triageFinding,
  type LlmProvider,
} from '@product-name/agent';
import {
  SsrfBlockedError,
  assertSafeUrl,
  decryptSecret,
  encryptSecret,
  generateOpaqueToken,
  type DnsResolver,
} from '@product-name/security';
import {
  AppError,
  createAlertRuleSchema,
  findingFilterSchema,
  updateAlertRuleSchema,
  updateFindingStatusSchema,
  type FindingCategory,
  type FindingSeverity,
  type FindingStatus,
} from '@product-name/shared';
import { z } from 'zod';
import { writeAuditLog } from './audit.js';
import { assertParamUuid, parseBody, parseQuery, requireAuth, verifyCsrf } from './middleware.js';
import { assertMinRole, resolveMembershipRole } from './orgs.js';

export interface GitHubClient {
  listRepos(token: string): Promise<Array<{ fullName: string; private: boolean }>>;
  createIssue(
    token: string,
    repoFullName: string,
    payload: { title: string; body: string },
  ): Promise<{ issueNumber: number; issueUrl: string }>;
}

const connectGitHubSchema = z.strictObject({
  installationId: z.string().trim().min(1).max(64),
  token: z.string().trim().min(10).max(500),
  selectedRepos: z.array(z.string().trim().min(3).max(200)).max(50).default([]),
});

const createGitHubIssueSchema = z.strictObject({
  repoFullName: z
    .string()
    .trim()
    .regex(/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/),
});

export interface FindingsIntegrationsDeps {
  pool: DbPool;
  masterKey: Buffer;
  masterKeyVersion: number;
  dashboardOrigin: string;
  llmProvider?: LlmProvider | undefined;
  llmBreaker?: SimpleCircuitBreaker | undefined;
  llmBudget?: OrgDailyTokenBudget | undefined;
  githubClient?: GitHubClient | undefined;
  dnsResolver?: DnsResolver | undefined;
}

export function createFindingsIntegrationsRouter(deps: FindingsIntegrationsDeps): Router {
  const router = Router();
  const breaker = deps.llmBreaker ?? new SimpleCircuitBreaker();
  const budget = deps.llmBudget ?? new OrgDailyTokenBudget();

  router.get('/sites/:siteId/findings', requireAuth, async (req, res, next) => {
    try {
      const siteId = assertParamUuid(req, 'siteId');
      const userId = req.ctx.session?.user.id ?? '';
      const filter = parseQuery(findingFilterSchema, req.query);
      const orgId = await lookupOrgIdForSite(deps.pool, siteId);
      if (!orgId) throw new AppError('NOT_FOUND', 'Site not found');

      const data = await withOrgTransaction(deps.pool, orgId, async (client) => {
        const role = await resolveMembershipRole(client, orgId, userId);
        assertMinRole(role, 'viewer');

        const conditions: string[] = ['site_id = $1'];
        const params: unknown[] = [siteId];
        if (filter.status) {
          params.push(filter.status);
          conditions.push(`status = $${String(params.length)}`);
        }
        if (filter.severity) {
          params.push(filter.severity);
          conditions.push(`severity = $${String(params.length)}`);
        }
        if (filter.category) {
          params.push(filter.category);
          conditions.push(`category = $${String(params.length)}`);
        }
        if (filter.from) {
          params.push(filter.from);
          conditions.push(`last_seen_at >= $${String(params.length)}::timestamptz`);
        }
        if (filter.to) {
          params.push(filter.to);
          conditions.push(`last_seen_at <= $${String(params.length)}::timestamptz`);
        }
        params.push(filter.limit);

        const sql = `SELECT id, journey_id, category, severity, status, title, regressed,
                            first_seen_at, last_seen_at, occurrence_count
                     FROM findings
                     WHERE ${conditions.join(' AND ')}
                     ORDER BY last_seen_at DESC
                     LIMIT $${String(params.length)}`;
        const rows = await client.query<{
          id: string;
          journey_id: string | null;
          category: FindingCategory;
          severity: FindingSeverity;
          status: FindingStatus;
          title: string;
          regressed: boolean;
          first_seen_at: Date;
          last_seen_at: Date;
          occurrence_count: number;
        }>(sql, params);
        return {
          items: rows.rows.map((r) => ({
            id: r.id,
            siteId,
            journeyId: r.journey_id,
            category: r.category,
            severity: r.severity,
            status: r.status,
            title: r.title,
            regressed: r.regressed,
            firstSeenAt: r.first_seen_at.toISOString(),
            lastSeenAt: r.last_seen_at.toISOString(),
            occurrenceCount: r.occurrence_count,
          })),
        };
      });
      res.status(200).json(data);
    } catch (err) {
      next(err);
    }
  });

  router.get('/findings/:findingId', requireAuth, async (req, res, next) => {
    try {
      const findingId = assertParamUuid(req, 'findingId');
      const userId = req.ctx.session?.user.id ?? '';
      const orgId = await lookupOrgIdForFinding(deps.pool, findingId);
      if (!orgId) throw new AppError('NOT_FOUND', 'Finding not found');

      const detail = await withOrgTransaction(deps.pool, orgId, async (client) => {
        const role = await resolveMembershipRole(client, orgId, userId);
        assertMinRole(role, 'viewer');
        const fRes = await client.query<{
          id: string;
          site_id: string;
          journey_id: string | null;
          category: FindingCategory;
          severity: FindingSeverity;
          status: FindingStatus;
          title: string;
          regressed: boolean;
          first_seen_at: Date;
          last_seen_at: Date;
          occurrence_count: number;
          resolved_at: Date | null;
        }>('SELECT * FROM findings WHERE id = $1', [findingId]);
        const f = fRes.rows[0];
        if (!f) throw new AppError('NOT_FOUND', 'Finding not found');

        const occurrences = await client.query(
          `SELECT id, run_id, run_step_id, detail, occurred_at
           FROM finding_occurrences WHERE finding_id = $1 ORDER BY occurred_at DESC LIMIT 25`,
          [findingId],
        );
        const analysis = await client.query<{
          id: string;
          model: string;
          prompt_version: string;
          summary: string;
          probable_cause: string;
          confidence: string;
          suggested_actions: string[];
          suggested_patch: string | null;
          evidence_refs: string[];
          redaction_report: Record<string, number>;
          created_at: Date;
        }>(
          `SELECT id, model, prompt_version, summary, probable_cause, confidence,
                  suggested_actions, suggested_patch, evidence_refs, redaction_report, created_at
           FROM ai_analyses WHERE finding_id = $1 ORDER BY created_at DESC LIMIT 1`,
          [findingId],
        );
        const ghLink = await client.query<{
          repo_full_name: string;
          issue_number: number;
          issue_url: string;
          created_at: Date;
        }>(
          `SELECT repo_full_name, issue_number, issue_url, created_at
           FROM github_links WHERE finding_id = $1`,
          [findingId],
        );

        return {
          id: f.id,
          siteId: f.site_id,
          journeyId: f.journey_id,
          category: f.category,
          severity: f.severity,
          status: f.status,
          title: f.title,
          regressed: f.regressed,
          firstSeenAt: f.first_seen_at.toISOString(),
          lastSeenAt: f.last_seen_at.toISOString(),
          occurrenceCount: f.occurrence_count,
          resolvedAt: f.resolved_at ? f.resolved_at.toISOString() : null,
          occurrences: occurrences.rows,
          analysis: analysis.rows[0] ?? null,
          githubLink: ghLink.rows[0] ?? null,
        };
      });
      res.status(200).json(detail);
    } catch (err) {
      next(err);
    }
  });

  router.patch('/findings/:findingId', requireAuth, verifyCsrf, async (req, res, next) => {
    try {
      const findingId = assertParamUuid(req, 'findingId');
      const userId = req.ctx.session?.user.id ?? '';
      const input = parseBody(updateFindingStatusSchema, req.body);
      const orgId = await lookupOrgIdForFinding(deps.pool, findingId);
      if (!orgId) throw new AppError('NOT_FOUND', 'Finding not found');

      const updated = await withOrgTransaction(deps.pool, orgId, async (client) => {
        const role = await resolveMembershipRole(client, orgId, userId);
        assertMinRole(role, 'member');
        const resRow = await client.query<{ id: string; status: FindingStatus }>(
          `UPDATE findings
           SET status = $2,
               resolved_at = CASE WHEN $2 = 'resolved' THEN now() ELSE NULL END,
               regressed = CASE WHEN $2 = 'resolved' THEN false ELSE regressed END
           WHERE id = $1
           RETURNING id, status`,
          [findingId, input.status],
        );
        const row = resRow.rows[0];
        if (!row) throw new AppError('NOT_FOUND', 'Finding not found');
        await writeAuditLog(client, {
          orgId,
          actorUserId: userId,
          action: 'finding.status_changed',
          targetType: 'finding',
          targetId: findingId,
          metadata: { status: input.status },
          ip: req.ip ?? null,
        });
        return row;
      });
      res.status(200).json(updated);
    } catch (err) {
      next(err);
    }
  });

  router.post('/findings/:findingId/analysis', requireAuth, verifyCsrf, async (req, res, next) => {
    try {
      const findingId = assertParamUuid(req, 'findingId');
      const userId = req.ctx.session?.user.id ?? '';
      const orgId = await lookupOrgIdForFinding(deps.pool, findingId);
      if (!orgId) throw new AppError('NOT_FOUND', 'Finding not found');

      const rawEvidence = await withOrgTransaction(deps.pool, orgId, async (client) => {
        const role = await resolveMembershipRole(client, orgId, userId);
        assertMinRole(role, 'member');
        const fRes = await client.query<{
          category: FindingCategory;
          severity: FindingSeverity;
          title: string;
        }>('SELECT category, severity, title FROM findings WHERE id = $1', [findingId]);
        const f = fRes.rows[0];
        if (!f) throw new AppError('NOT_FOUND', 'Finding not found');
        const occ = await client.query<{
          detail: { message?: string; stepDescription?: string; stackTrace?: string; url?: string };
        }>(
          'SELECT detail FROM finding_occurrences WHERE finding_id = $1 ORDER BY occurred_at DESC LIMIT 1',
          [findingId],
        );
        const d = occ.rows[0]?.detail;
        return {
          findingId,
          category: f.category,
          severity: f.severity,
          title: f.title,
          stepDescription: d?.stepDescription ?? 'Unknown step',
          errorMessage: d?.message ?? f.title,
          stackTrace: d?.stackTrace,
          requestUrl: d?.url,
        };
      });

      if (!deps.llmProvider) {
        res.status(503).json({
          error: {
            code: 'INTERNAL',
            message: 'Analysis unavailable. AI provider is not configured.',
            requestId: req.ctx.requestId,
          },
        });
        return;
      }

      let triaged;
      try {
        triaged = await triageFinding(orgId, rawEvidence, {
          provider: deps.llmProvider,
          breaker,
          budget,
        });
      } catch (err) {
        if (err instanceof BudgetExceededError) {
          throw new AppError('RATE_LIMITED', err.message);
        }
        if (err instanceof CircuitOpenError) {
          throw new AppError('INTERNAL', 'Analysis unavailable. Please retry shortly.');
        }
        throw new AppError('INTERNAL', 'Analysis unavailable. Please retry.');
      }

      const saved = await withOrgTransaction(deps.pool, orgId, async (client) => {
        const rowRes = await client.query<{ id: string }>(
          `INSERT INTO ai_analyses (
             org_id, finding_id, model, prompt_version, summary, probable_cause,
             confidence, suggested_actions, suggested_patch, evidence_refs,
             redaction_report, tokens_in, tokens_out
           ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8::jsonb,$9,$10::jsonb,$11::jsonb,$12,$13)
           RETURNING id`,
          [
            orgId,
            findingId,
            triaged.model,
            triaged.promptVersion,
            triaged.analysis.summary,
            triaged.analysis.probable_cause,
            triaged.analysis.confidence,
            JSON.stringify(triaged.analysis.suggested_actions),
            triaged.analysis.suggested_patch,
            JSON.stringify(triaged.evidenceRefs),
            JSON.stringify(triaged.redactionReport),
            triaged.tokensIn,
            triaged.tokensOut,
          ],
        );
        return {
          id: rowRes.rows[0]?.id ?? '',
          ...triaged.analysis,
          model: triaged.model,
          promptVersion: triaged.promptVersion,
          evidenceRefs: triaged.evidenceRefs,
          redactionReport: triaged.redactionReport,
          disclaimer: 'AI suggestion. Review before acting.',
        };
      });
      res.status(201).json(saved);
    } catch (err) {
      next(err);
    }
  });

  router.post(
    '/orgs/:orgId/integrations/github',
    requireAuth,
    verifyCsrf,
    async (req, res, next) => {
      try {
        const orgId = assertParamUuid(req, 'orgId');
        const userId = req.ctx.session?.user.id ?? '';
        const input = parseBody(connectGitHubSchema, req.body);
        const env = encryptSecret(input.token, deps.masterKey, deps.masterKeyVersion);

        const saved = await withOrgTransaction(deps.pool, orgId, async (client) => {
          const role = await resolveMembershipRole(client, orgId, userId);
          assertMinRole(role, 'admin');
          const row = await client.query<{ id: string }>(
            `INSERT INTO integrations (
               org_id, provider, status, config, secret_ciphertext, secret_nonce,
               wrapped_key, key_version, created_by
             ) VALUES ($1, 'github', 'active', $2::jsonb, $3, $4, $5, $6, $7)
             ON CONFLICT (org_id, provider) DO UPDATE
               SET status = 'active',
                   config = EXCLUDED.config,
                   secret_ciphertext = EXCLUDED.secret_ciphertext,
                   secret_nonce = EXCLUDED.secret_nonce,
                   wrapped_key = EXCLUDED.wrapped_key,
                   key_version = EXCLUDED.key_version
             RETURNING id`,
            [
              orgId,
              JSON.stringify({
                installationId: input.installationId,
                selectedRepos: input.selectedRepos,
              }),
              env.ciphertext,
              env.nonce,
              env.wrappedKey,
              env.keyVersion,
              userId,
            ],
          );
          await writeAuditLog(client, {
            orgId,
            actorUserId: userId,
            action: 'integration.connected',
            targetType: 'integration',
            targetId: row.rows[0]?.id ?? '',
            metadata: { provider: 'github', installationId: input.installationId },
            ip: req.ip ?? null,
          });
          return { id: row.rows[0]?.id ?? '', provider: 'github', status: 'active' };
        });
        res.status(201).json(saved);
      } catch (err) {
        next(err);
      }
    },
  );

  router.get('/orgs/:orgId/integrations/github/repos', requireAuth, async (req, res, next) => {
    try {
      const orgId = assertParamUuid(req, 'orgId');
      const userId = req.ctx.session?.user.id ?? '';
      const token = await withOrgTransaction(deps.pool, orgId, async (client) => {
        const role = await resolveMembershipRole(client, orgId, userId);
        assertMinRole(role, 'admin');
        const row = await client.query<{
          secret_ciphertext: Buffer;
          secret_nonce: Buffer;
          wrapped_key: Buffer;
          key_version: number;
        }>(
          `SELECT secret_ciphertext, secret_nonce, wrapped_key, key_version
           FROM integrations WHERE org_id = $1 AND provider = 'github'`,
          [orgId],
        );
        const rec = row.rows[0];
        if (!rec) throw new AppError('NOT_FOUND', 'GitHub integration not connected');
        return decryptSecret(
          {
            ciphertext: rec.secret_ciphertext,
            nonce: rec.secret_nonce,
            wrappedKey: rec.wrapped_key,
            keyVersion: rec.key_version,
          },
          deps.masterKey,
        );
      });
      if (!deps.githubClient) throw new AppError('INTERNAL', 'GitHub client not configured');
      const repos = await deps.githubClient.listRepos(token);
      res.status(200).json({ repos });
    } catch (err) {
      next(err);
    }
  });

  router.post(
    '/findings/:findingId/github-issue',
    requireAuth,
    verifyCsrf,
    async (req, res, next) => {
      try {
        const findingId = assertParamUuid(req, 'findingId');
        const userId = req.ctx.session?.user.id ?? '';
        const input = parseBody(createGitHubIssueSchema, req.body);
        const orgId = await lookupOrgIdForFinding(deps.pool, findingId);
        if (!orgId) throw new AppError('NOT_FOUND', 'Finding not found');

        const prep = await withOrgTransaction(deps.pool, orgId, async (client) => {
          const role = await resolveMembershipRole(client, orgId, userId);
          assertMinRole(role, 'member');
          const existing = await client.query<{
            repo_full_name: string;
            issue_number: number;
            issue_url: string;
          }>(
            'SELECT repo_full_name, issue_number, issue_url FROM github_links WHERE finding_id = $1',
            [findingId],
          );
          if (existing.rows[0]) {
            return { existing: existing.rows[0] };
          }
          const fRes = await client.query<{ title: string; severity: string; category: string }>(
            'SELECT title, severity, category FROM findings WHERE id = $1',
            [findingId],
          );
          const f = fRes.rows[0];
          if (!f) throw new AppError('NOT_FOUND', 'Finding not found');
          const aRes = await client.query<{
            summary: string;
            probable_cause: string;
            confidence: string;
          }>(
            'SELECT summary, probable_cause, confidence FROM ai_analyses WHERE finding_id = $1 ORDER BY created_at DESC LIMIT 1',
            [findingId],
          );
          const intRes = await client.query<{
            id: string;
            secret_ciphertext: Buffer;
            secret_nonce: Buffer;
            wrapped_key: Buffer;
            key_version: number;
          }>(
            `SELECT id, secret_ciphertext, secret_nonce, wrapped_key, key_version
             FROM integrations WHERE org_id = $1 AND provider = 'github' AND status = 'active'`,
            [orgId],
          );
          const integration = intRes.rows[0];
          if (!integration) {
            throw new AppError('CONFLICT', 'GitHub connection needs attention. Please reconnect.');
          }
          return { existing: null, finding: f, analysis: aRes.rows[0] ?? null, integration };
        });

        if (prep.existing) {
          res.status(200).json({
            repoFullName: prep.existing.repo_full_name,
            issueNumber: prep.existing.issue_number,
            issueUrl: prep.existing.issue_url,
            alreadyExisted: true,
          });
          return;
        }
        if (!deps.githubClient) throw new AppError('INTERNAL', 'GitHub client not configured');

        const token = decryptSecret(
          {
            ciphertext: prep.integration.secret_ciphertext,
            nonce: prep.integration.secret_nonce,
            wrappedKey: prep.integration.wrapped_key,
            keyVersion: prep.integration.key_version,
          },
          deps.masterKey,
        );

        const bodyLines = [
          `Severity: ${prep.finding.severity}`,
          `Category: ${prep.finding.category}`,
          `Evidence link: ${deps.dashboardOrigin}/findings/${findingId}`,
        ];
        if (prep.analysis) {
          bodyLines.push(
            '',
            '## AI suggestion (review before acting)',
            `Confidence: ${prep.analysis.confidence}`,
            prep.analysis.summary,
            `Probable cause: ${prep.analysis.probable_cause}`,
          );
        }

        let created;
        try {
          created = await deps.githubClient.createIssue(token, input.repoFullName, {
            title: `[${prep.finding.severity}] ${prep.finding.title}`.slice(0, 200),
            body: bodyLines.join('\n'),
          });
        } catch {
          await withOrgTransaction(deps.pool, orgId, async (client) => {
            await client.query(`UPDATE integrations SET status = 'needs_attention' WHERE id = $1`, [
              prep.integration.id,
            ]);
          });
          throw new AppError('CONFLICT', 'GitHub connection needs attention. Please reconnect.');
        }

        await withOrgTransaction(deps.pool, orgId, async (client) => {
          await client.query(
            `INSERT INTO github_links (org_id, finding_id, integration_id, repo_full_name, issue_number, issue_url, created_by)
             VALUES ($1, $2, $3, $4, $5, $6, $7)
             ON CONFLICT (finding_id) DO NOTHING`,
            [
              orgId,
              findingId,
              prep.integration.id,
              input.repoFullName,
              created.issueNumber,
              created.issueUrl,
              userId,
            ],
          );
        });
        res.status(201).json({
          repoFullName: input.repoFullName,
          issueNumber: created.issueNumber,
          issueUrl: created.issueUrl,
          alreadyExisted: false,
        });
      } catch (err) {
        next(err);
      }
    },
  );

  router.get('/orgs/:orgId/alert-rules', requireAuth, async (req, res, next) => {
    try {
      const orgId = assertParamUuid(req, 'orgId');
      const userId = req.ctx.session?.user.id ?? '';
      const rules = await withOrgTransaction(deps.pool, orgId, async (client) => {
        const role = await resolveMembershipRole(client, orgId, userId);
        assertMinRole(role, 'admin');
        const rows = await client.query<{
          id: string;
          site_id: string | null;
          min_severity: string;
          channel: string;
          target: string;
          enabled: boolean;
          created_at: Date;
        }>(
          `SELECT id, site_id, min_severity, channel, target, enabled, created_at
           FROM alert_rules WHERE org_id = $1 ORDER BY created_at DESC`,
          [orgId],
        );
        return rows.rows.map((r) => ({
          id: r.id,
          siteId: r.site_id,
          minSeverity: r.min_severity,
          channel: r.channel,
          target: r.target,
          enabled: r.enabled,
          createdAt: r.created_at.toISOString(),
        }));
      });
      res.status(200).json({ rules });
    } catch (err) {
      next(err);
    }
  });

  router.post('/orgs/:orgId/alert-rules', requireAuth, verifyCsrf, async (req, res, next) => {
    try {
      const orgId = assertParamUuid(req, 'orgId');
      const userId = req.ctx.session?.user.id ?? '';
      const input = parseBody(createAlertRuleSchema, req.body);

      let webhookSecret: string | null = null;
      let enc: ReturnType<typeof encryptSecret> | null = null;
      if (input.channel === 'webhook') {
        try {
          await assertSafeUrl(input.target, deps.dnsResolver ? { resolver: deps.dnsResolver } : {});
        } catch (err) {
          if (err instanceof SsrfBlockedError) {
            throw new AppError('VALIDATION_ERROR', err.message);
          }
          throw err;
        }
        webhookSecret = `whsec_${generateOpaqueToken(24)}`;
        enc = encryptSecret(webhookSecret, deps.masterKey, deps.masterKeyVersion);
      }

      const created = await withOrgTransaction(deps.pool, orgId, async (client) => {
        const role = await resolveMembershipRole(client, orgId, userId);
        assertMinRole(role, 'admin');
        const row = await client.query<{ id: string }>(
          `INSERT INTO alert_rules (
             org_id, site_id, min_severity, channel, target,
             secret_ciphertext, secret_nonce, wrapped_key, key_version, enabled, created_by
           ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)
           RETURNING id`,
          [
            orgId,
            input.siteId ?? null,
            input.minSeverity,
            input.channel,
            input.target,
            enc?.ciphertext ?? null,
            enc?.nonce ?? null,
            enc?.wrappedKey ?? null,
            enc?.keyVersion ?? null,
            input.enabled,
            userId,
          ],
        );
        return {
          id: row.rows[0]?.id ?? '',
          channel: input.channel,
          target: input.target,
          minSeverity: input.minSeverity,
          enabled: input.enabled,
          ...(webhookSecret ? { signingSecretOnce: webhookSecret } : {}),
        };
      });
      res.status(201).json(created);
    } catch (err) {
      next(err);
    }
  });

  router.patch(
    '/orgs/:orgId/alert-rules/:ruleId',
    requireAuth,
    verifyCsrf,
    async (req, res, next) => {
      try {
        const orgId = assertParamUuid(req, 'orgId');
        const ruleId = assertParamUuid(req, 'ruleId');
        const userId = req.ctx.session?.user.id ?? '';
        const input = parseBody(updateAlertRuleSchema, req.body);

        const updated = await withOrgTransaction(deps.pool, orgId, async (client) => {
          const role = await resolveMembershipRole(client, orgId, userId);
          assertMinRole(role, 'admin');
          const cur = await client.query<{
            min_severity: string;
            enabled: boolean;
            target: string;
            channel: string;
          }>('SELECT min_severity, enabled, target, channel FROM alert_rules WHERE id = $1', [
            ruleId,
          ]);
          const existing = cur.rows[0];
          if (!existing) throw new AppError('NOT_FOUND', 'Alert rule not found');
          if (input.target && existing.channel === 'webhook') {
            await assertSafeUrl(
              input.target,
              deps.dnsResolver ? { resolver: deps.dnsResolver } : {},
            );
          }
          const row = await client.query<{
            id: string;
            min_severity: string;
            enabled: boolean;
            target: string;
            channel: string;
          }>(
            `UPDATE alert_rules SET min_severity = $2, enabled = $3, target = $4 WHERE id = $1
           RETURNING id, min_severity, enabled, target, channel`,
            [
              ruleId,
              input.minSeverity ?? existing.min_severity,
              input.enabled ?? existing.enabled,
              input.target ?? existing.target,
            ],
          );
          return row.rows[0];
        });
        res.status(200).json(updated);
      } catch (err) {
        next(err);
      }
    },
  );

  router.delete(
    '/orgs/:orgId/alert-rules/:ruleId',
    requireAuth,
    verifyCsrf,
    async (req, res, next) => {
      try {
        const orgId = assertParamUuid(req, 'orgId');
        const ruleId = assertParamUuid(req, 'ruleId');
        const userId = req.ctx.session?.user.id ?? '';
        await withOrgTransaction(deps.pool, orgId, async (client) => {
          const role = await resolveMembershipRole(client, orgId, userId);
          assertMinRole(role, 'admin');
          const del = await client.query('DELETE FROM alert_rules WHERE id = $1 RETURNING id', [
            ruleId,
          ]);
          if (del.rows.length === 0) throw new AppError('NOT_FOUND', 'Alert rule not found');
        });
        res.status(204).end();
      } catch (err) {
        next(err);
      }
    },
  );

  return router;
}

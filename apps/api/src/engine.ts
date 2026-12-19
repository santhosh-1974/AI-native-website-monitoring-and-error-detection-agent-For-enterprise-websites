import type { DbClient } from '@product-name/db';
import type { DetectedProblem } from '@product-name/runner';
import {
  decryptSecret,
  safeFetch,
  signWebhookPayload,
  type DnsResolver,
} from '@product-name/security';
import type { FindingSeverity } from '@product-name/shared';
import type { EmailSender } from './email.js';

const SEVERITY_RANK: Readonly<Record<FindingSeverity, number>> = {
  low: 1,
  medium: 2,
  high: 3,
  critical: 4,
};

const AUTO_RESOLVE_PASSING_RUNS = 3; // Decision D-10 (assumption)

async function enqueueMatchingNotifications(
  client: DbClient,
  orgId: string,
  siteId: string,
  findingId: string,
  runId: string,
  severity: FindingSeverity,
  event: 'opened' | 'regressed' | 'severity_increased' | 'resolved',
): Promise<void> {
  const rules = await client.query<{ id: string; min_severity: FindingSeverity }>(
    `SELECT id, min_severity FROM alert_rules
     WHERE org_id = $1 AND enabled = true AND (site_id IS NULL OR site_id = $2)`,
    [orgId, siteId],
  );
  for (const rule of rules.rows) {
    if (SEVERITY_RANK[severity] >= SEVERITY_RANK[rule.min_severity]) {
      await client.query(
        `INSERT INTO notifications (org_id, alert_rule_id, finding_id, run_id, event, status)
         VALUES ($1, $2, $3, $4, $5, 'pending')
         ON CONFLICT (alert_rule_id, finding_id, event, run_id) DO NOTHING`,
        [orgId, rule.id, findingId, runId, event],
      );
    }
  }
}

/**
 * Records detected findings for a completed run, handles deduplication,
 * regression reopening, and D-10 auto-resolution after 3 consecutive passes.
 */
export async function recordRunOutcome(
  client: DbClient,
  input: {
    orgId: string;
    siteId: string;
    journeyId: string;
    runId: string;
    status: 'passed' | 'failed';
    flaky: boolean;
    durationMs: number;
    problems: ReadonlyArray<DetectedProblem>;
  },
): Promise<{ findingIds: string[]; autoResolvedIds: string[] }> {
  await client.query(
    `UPDATE runs
     SET status = $2, flaky = $3, duration_ms = $4, finished_at = now()
     WHERE id = $1`,
    [input.runId, input.status, input.flaky, input.durationMs],
  );

  const findingIds: string[] = [];
  for (const problem of input.problems) {
    const existing = await client.query<{
      id: string;
      status: string;
      severity: FindingSeverity;
    }>('SELECT id, status, severity FROM findings WHERE site_id = $1 AND fingerprint = $2', [
      input.siteId,
      problem.fingerprint,
    ]);

    const prev = existing.rows[0];
    if (!prev) {
      const inserted = await client.query<{ id: string }>(
        `INSERT INTO findings (
           org_id, site_id, journey_id, fingerprint, category, severity, status,
           title, regressed, first_seen_at, last_seen_at, occurrence_count
         ) VALUES ($1,$2,$3,$4,$5,$6,'open',$7,false,now(),now(),1)
         RETURNING id`,
        [
          input.orgId,
          input.siteId,
          input.journeyId,
          problem.fingerprint,
          problem.category,
          problem.severity,
          problem.title,
        ],
      );
      const id = inserted.rows[0]?.id ?? '';
      findingIds.push(id);
      await client.query(
        `INSERT INTO finding_occurrences (org_id, finding_id, run_id, detail, occurred_at)
         VALUES ($1, $2, $3, $4::jsonb, now())`,
        [
          input.orgId,
          id,
          input.runId,
          JSON.stringify({
            message: problem.message,
            url: problem.url,
            stepIndex: problem.stepIndex,
            stepDescription: problem.stepDescription,
            stackTrace: problem.stackTrace ?? null,
          }),
        ],
      );
      await enqueueMatchingNotifications(
        client,
        input.orgId,
        input.siteId,
        id,
        input.runId,
        problem.severity,
        'opened',
      );
      continue;
    }

    findingIds.push(prev.id);
    const isRegressed = prev.status === 'resolved';
    const severityIncreased = SEVERITY_RANK[problem.severity] > SEVERITY_RANK[prev.severity];
    const nextSeverity = severityIncreased ? problem.severity : prev.severity;
    const nextStatus = isRegressed ? 'open' : prev.status;

    await client.query(
      `UPDATE findings
       SET status = $2,
           severity = $3,
           regressed = CASE WHEN $4 THEN true ELSE regressed END,
           resolved_at = CASE WHEN $4 THEN NULL ELSE resolved_at END,
           last_seen_at = now(),
           occurrence_count = occurrence_count + 1
       WHERE id = $1`,
      [prev.id, nextStatus, nextSeverity, isRegressed],
    );
    await client.query(
      `INSERT INTO finding_occurrences (org_id, finding_id, run_id, detail, occurred_at)
       VALUES ($1, $2, $3, $4::jsonb, now())`,
      [
        input.orgId,
        prev.id,
        input.runId,
        JSON.stringify({
          message: problem.message,
          url: problem.url,
          stepIndex: problem.stepIndex,
          stepDescription: problem.stepDescription,
          stackTrace: problem.stackTrace ?? null,
        }),
      ],
    );

    if (isRegressed) {
      await enqueueMatchingNotifications(
        client,
        input.orgId,
        input.siteId,
        prev.id,
        input.runId,
        nextSeverity,
        'regressed',
      );
    } else if (severityIncreased) {
      await enqueueMatchingNotifications(
        client,
        input.orgId,
        input.siteId,
        prev.id,
        input.runId,
        nextSeverity,
        'severity_increased',
      );
    }
  }

  // Decision D-10: auto-resolve open findings after 3 consecutive passing runs of the journey.
  const autoResolvedIds: string[] = [];
  if (input.status === 'passed') {
    const recent = await client.query<{ status: string }>(
      `SELECT status FROM runs
       WHERE journey_id = $1 AND status IN ('passed', 'failed')
       ORDER BY finished_at DESC NULLS LAST, queued_at DESC
       LIMIT $2`,
      [input.journeyId, AUTO_RESOLVE_PASSING_RUNS],
    );
    if (
      recent.rows.length === AUTO_RESOLVE_PASSING_RUNS &&
      recent.rows.every((r) => r.status === 'passed')
    ) {
      const resolvedRows = await client.query<{ id: string; severity: FindingSeverity }>(
        `UPDATE findings
         SET status = 'resolved', resolved_at = now(), regressed = false
         WHERE journey_id = $1 AND status IN ('open', 'acknowledged')
         RETURNING id, severity`,
        [input.journeyId],
      );
      for (const f of resolvedRows.rows) {
        autoResolvedIds.push(f.id);
        await enqueueMatchingNotifications(
          client,
          input.orgId,
          input.siteId,
          f.id,
          input.runId,
          f.severity,
          'resolved',
        );
      }
    }
  }

  return { findingIds, autoResolvedIds };
}

/**
 * Dispatches pending email and SSRF-guarded HMAC-signed webhook notifications.
 */
export async function dispatchPendingNotifications(
  client: DbClient,
  orgId: string,
  deps: {
    emailSender: EmailSender;
    masterKey: Buffer;
    dnsResolver?: DnsResolver | undefined;
    fetchImpl?: typeof fetch | undefined;
  },
): Promise<{ sent: number; failed: number }> {
  const rows = await client.query<{
    id: string;
    event: string;
    channel: 'email' | 'webhook';
    target: string;
    finding_id: string;
    title: string;
    severity: string;
    secret_ciphertext: Buffer | null;
    secret_nonce: Buffer | null;
    wrapped_key: Buffer | null;
    key_version: number | null;
  }>(
    `SELECT n.id, n.event, r.channel, r.target, n.finding_id, f.title, f.severity,
            r.secret_ciphertext, r.secret_nonce, r.wrapped_key, r.key_version
     FROM notifications n
     JOIN alert_rules r ON r.id = n.alert_rule_id
     JOIN findings f ON f.id = n.finding_id
     WHERE n.org_id = $1 AND n.status = 'pending' AND n.attempts < 5
     ORDER BY n.created_at ASC
     LIMIT 25`,
    [orgId],
  );

  let sent = 0;
  let failed = 0;
  for (const row of rows.rows) {
    try {
      if (row.channel === 'email') {
        await deps.emailSender.send({
          to: row.target,
          subject: `[${row.severity}] Finding ${row.event}: ${row.title}`,
          text: `Finding ${row.finding_id} (${row.severity}) event: ${row.event}. Title: ${row.title}`,
        });
      } else {
        if (!row.secret_ciphertext || !row.secret_nonce || !row.wrapped_key || !row.key_version) {
          throw new Error('Missing encrypted webhook secret');
        }
        const secret = decryptSecret(
          {
            ciphertext: row.secret_ciphertext,
            nonce: row.secret_nonce,
            wrappedKey: row.wrapped_key,
            keyVersion: row.key_version,
          },
          deps.masterKey,
        );
        const body = JSON.stringify({
          event: row.event,
          findingId: row.finding_id,
          severity: row.severity,
          title: row.title,
        });
        const sig = signWebhookPayload(secret, Math.floor(Date.now() / 1000), body);
        const res = await safeFetch(row.target, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            'x-product-signature': sig,
          },
          body,
          timeoutMs: 8_000,
          ...(deps.dnsResolver ? { resolver: deps.dnsResolver } : {}),
          ...(deps.fetchImpl ? { fetchImpl: deps.fetchImpl } : {}),
        });
        if (!res.ok) {
          throw new Error(`Webhook returned HTTP ${String(res.status)}`);
        }
      }

      await client.query(
        `UPDATE notifications SET status = 'sent', attempts = attempts + 1, sent_at = now(), last_error = NULL
         WHERE id = $1`,
        [row.id],
      );
      sent += 1;
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Delivery failed';
      await client.query(
        `UPDATE notifications SET status = 'failed', attempts = attempts + 1, last_error = $2
         WHERE id = $1`,
        [row.id, msg.slice(0, 500)],
      );
      failed += 1;
    }
  }
  return { sent, failed };
}

/**
 * Enqueues scheduled runs for active journeys on verified sites.
 * Skips paused sites, archived journeys, and journeys with an active queued/running run.
 */
export async function scheduleDueRuns(client: DbClient, orgId: string): Promise<string[]> {
  const candidates = await client.query<{
    journey_id: string;
    site_id: string;
    current_version_id: string;
    schedule_minutes: number;
  }>(
    `SELECT j.id AS journey_id, j.site_id, j.current_version_id, j.schedule_minutes
     FROM journeys j
     JOIN sites s ON s.id = j.site_id
     WHERE j.org_id = $1
       AND j.status = 'active'
       AND j.current_version_id IS NOT NULL
       AND j.schedule_minutes IS NOT NULL
       AND s.status = 'verified'
       AND s.verified_at IS NOT NULL
       AND NOT EXISTS (
         SELECT 1 FROM runs r
         WHERE r.journey_id = j.id AND r.status IN ('queued', 'running')
       )`,
    [orgId],
  );

  const created: string[] = [];
  for (const c of candidates.rows) {
    const dueRes = await client.query<{ last_run: Date | null }>(
      `SELECT MAX(queued_at) AS last_run FROM runs WHERE journey_id = $1 AND trigger = 'schedule'`,
      [c.journey_id],
    );
    const lastRun = dueRes.rows[0]?.last_run;
    if (lastRun && Date.now() - lastRun.getTime() < c.schedule_minutes * 60_000) {
      continue;
    }
    const inserted = await client.query<{ id: string }>(
      `INSERT INTO runs (org_id, site_id, journey_id, journey_version_id, trigger, status)
       VALUES ($1, $2, $3, $4, 'schedule', 'queued')
       RETURNING id`,
      [orgId, c.site_id, c.journey_id, c.current_version_id],
    );
    if (inserted.rows[0]?.id) {
      created.push(inserted.rows[0].id);
    }
  }
  return created;
}

/**
 * Deletes expired sessions, tokens, invitations, and artifact rows per BACKEND_SCHEMA.md section 8.
 */
export async function runRetentionCleanup(client: DbClient): Promise<{
  sessionsDeleted: number;
  tokensDeleted: number;
  artifactsDeleted: number;
}> {
  const s = await client.query('DELETE FROM sessions WHERE expires_at < now()');
  const t = await client.query(
    "DELETE FROM email_tokens WHERE expires_at < now() - interval '30 days'",
  );
  const a = await client.query('DELETE FROM artifacts WHERE expires_at < now()');
  return {
    sessionsDeleted: s.rowCount ?? 0,
    tokensDeleted: t.rowCount ?? 0,
    artifactsDeleted: a.rowCount ?? 0,
  };
}

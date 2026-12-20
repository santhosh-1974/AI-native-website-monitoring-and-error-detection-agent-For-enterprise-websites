import { Queue, Worker, type Job } from 'bullmq';
import { Redis } from 'ioredis';
import { lookupOrgIdForRun, withOrgTransaction, type DbPool } from '@product-name/db';
import {
  PlaywrightJourneyDriver,
  executeJourneyWithRetry,
  type PlaywrightDriverOptions,
} from '@product-name/runner';
import { decryptSecret } from '@product-name/security';
import type { JourneyStep } from '@product-name/shared';

export const RUNS_QUEUE_NAME = 'runs';
export const RUNS_DLQ_NAME = 'runs-dlq';

export interface RunJobPayload {
  runId: string;
}

export interface RunnerArtifactSink {
  putObject(key: string, data: Buffer, contentType: string): Promise<void>;
}

export interface ExecuteRunJobDeps {
  pool: DbPool;
  storage: RunnerArtifactSink;
  masterKey: Buffer;
  driverOptions?:
    Omit<PlaywrightDriverOptions, 'hasCredentialSteps' | 'secretSentinels'> | undefined;
}

/**
 * Executes a single queued run inside an org-scoped transaction:
 * 1. Resolves org_id via narrow SECURITY DEFINER helper.
 * 2. Re-checks site status === 'verified' (central guard in worker too).
 * 3. Loads approved journey_version steps and decrypts any referenced credentials.
 * 4. Runs Playwright in an isolated context with full request SSRF interception.
 * 5. Persists run_steps (never secret values), artifacts (sanitized trace/HAR/screenshots),
 *    findings (deduped), and finalizes run status.
 */
export async function executeRunJob(runId: string, deps: ExecuteRunJobDeps): Promise<void> {
  const orgId = await lookupOrgIdForRun(deps.pool, runId);
  if (!orgId) {
    throw new Error(`Run not found: ${runId}`);
  }

  const jobData = await withOrgTransaction(deps.pool, orgId, async (client) => {
    const res = await client.query<{
      id: string;
      site_id: string;
      journey_id: string;
      journey_version_id: string;
      site_status: string;
      site_verified_at: Date | null;
      hostname: string;
      steps: JourneyStep[];
      status: string;
    }>(
      `SELECT r.id, r.site_id, r.journey_id, r.journey_version_id,
              s.status AS site_status, s.verified_at AS site_verified_at, s.hostname,
              v.steps, r.status
       FROM runs r
       JOIN sites s ON s.id = r.site_id
       JOIN journey_versions v ON v.id = r.journey_version_id
       WHERE r.id = $1`,
      [runId],
    );
    const row = res.rows[0];
    if (!row) {
      throw new Error(`Run record missing under org scope: ${runId}`);
    }
    if (row.site_status !== 'verified' || row.site_verified_at === null) {
      await client.query(
        `UPDATE runs SET status = 'errored', error_message = 'SITE_NOT_VERIFIED', finished_at = now()
         WHERE id = $1`,
        [runId],
      );
      throw new Error('SITE_NOT_VERIFIED');
    }
    await client.query(
      `UPDATE runs SET status = 'running', started_at = COALESCE(started_at, now()) WHERE id = $1`,
      [runId],
    );
    return row;
  });

  const hasCredentialSteps = jobData.steps.some(
    (s) => s.action === 'fill' && s.credentialRef !== undefined,
  );
  const credentialCache = new Map<string, string>();
  const resolveCredential = async (ref: string): Promise<string | undefined> => {
    const cached = credentialCache.get(ref);
    if (cached !== undefined) return cached;
    const secret = await withOrgTransaction(deps.pool, orgId, async (client) => {
      const credRes = await client.query<{
        ciphertext: Buffer;
        nonce: Buffer;
        wrapped_key: Buffer;
        key_version: number;
      }>(
        `SELECT ciphertext, nonce, wrapped_key, key_version
         FROM site_credentials WHERE site_id = $1 AND label = $2`,
        [jobData.site_id, ref],
      );
      const row = credRes.rows[0];
      if (!row) return undefined;
      return decryptSecret(
        {
          ciphertext: row.ciphertext,
          nonce: row.nonce,
          wrappedKey: row.wrapped_key,
          keyVersion: row.key_version,
        },
        deps.masterKey,
      );
    });
    if (secret !== undefined) {
      credentialCache.set(ref, secret);
    }
    return secret;
  };

  let latestDriver: PlaywrightJourneyDriver | undefined;
  const summary = await executeJourneyWithRetry(
    jobData.steps,
    async () => {
      if (latestDriver) {
        await latestDriver.dispose();
      }
      const driver = await PlaywrightJourneyDriver.create({
        ...deps.driverOptions,
        hasCredentialSteps,
        secretSentinels: [...credentialCache.values()],
      });
      latestDriver = driver;
      return driver;
    },
    {
      siteId: jobData.site_id,
      verifiedHostname: jobData.hostname,
      resolveCredential,
      maxDurationMs: 300_000,
    },
  );

  let traceZip: Buffer | undefined;
  let harJson: Buffer | undefined;
  if (latestDriver) {
    try {
      const arts = await latestDriver.finalizeArtifacts();
      traceZip = arts.traceZip;
      harJson = arts.harJson;
    } finally {
      await latestDriver.dispose();
    }
  }

  const expiresAt = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000);
  const uploadedArtifacts: Array<{
    kind: 'screenshot' | 'trace' | 'har';
    storageKey: string;
    contentType: string;
    sizeBytes: number;
    stepIndex: number | null;
  }> = [];

  for (const step of summary.steps) {
    if (step.screenshotPng) {
      const key = `orgs/${orgId}/sites/${jobData.site_id}/runs/${runId}/step-${String(step.stepIndex)}.png`;
      await deps.storage.putObject(key, step.screenshotPng, 'image/png');
      uploadedArtifacts.push({
        kind: 'screenshot',
        storageKey: key,
        contentType: 'image/png',
        sizeBytes: step.screenshotPng.byteLength,
        stepIndex: step.stepIndex,
      });
    }
  }

  if (traceZip) {
    const key = `orgs/${orgId}/sites/${jobData.site_id}/runs/${runId}/trace.zip`;
    await deps.storage.putObject(key, traceZip, 'application/zip');
    uploadedArtifacts.push({
      kind: 'trace',
      storageKey: key,
      contentType: 'application/zip',
      sizeBytes: traceZip.byteLength,
      stepIndex: null,
    });
  }

  if (harJson) {
    const key = `orgs/${orgId}/sites/${jobData.site_id}/runs/${runId}/run.har`;
    await deps.storage.putObject(key, harJson, 'application/json');
    uploadedArtifacts.push({
      kind: 'har',
      storageKey: key,
      contentType: 'application/json',
      sizeBytes: harJson.byteLength,
      stepIndex: null,
    });
  }

  await withOrgTransaction(deps.pool, orgId, async (client) => {
    const stepIdByIndex = new Map<number, string>();
    for (const step of summary.steps) {
      const detail = {
        status: step.status,
        errorMessage: step.errorMessage ?? null,
        eventCount: step.events.length,
      };
      const sRes = await client.query<{ id: string }>(
        `INSERT INTO run_steps (org_id, run_id, step_index, action, description, status, duration_ms, detail)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb)
         ON CONFLICT (run_id, step_index) DO UPDATE
           SET status = EXCLUDED.status,
               duration_ms = EXCLUDED.duration_ms,
               detail = EXCLUDED.detail
         RETURNING id`,
        [
          orgId,
          runId,
          step.stepIndex,
          step.action,
          step.description,
          step.status,
          step.durationMs,
          JSON.stringify(detail),
        ],
      );
      if (sRes.rows[0]?.id) {
        stepIdByIndex.set(step.stepIndex, sRes.rows[0].id);
      }
    }

    for (const art of uploadedArtifacts) {
      await client.query(
        `INSERT INTO artifacts (org_id, run_id, run_step_id, kind, storage_key, content_type, size_bytes, expires_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
         ON CONFLICT (storage_key) DO NOTHING`,
        [
          orgId,
          runId,
          art.stepIndex !== null ? (stepIdByIndex.get(art.stepIndex) ?? null) : null,
          art.kind,
          art.storageKey,
          art.contentType,
          art.sizeBytes,
          expiresAt,
        ],
      );
    }

    for (const problem of summary.problems) {
      const existing = await client.query<{ id: string; status: string }>(
        'SELECT id, status FROM findings WHERE site_id = $1 AND fingerprint = $2',
        [jobData.site_id, problem.fingerprint],
      );
      const prev = existing.rows[0];
      if (!prev) {
        const ins = await client.query<{ id: string }>(
          `INSERT INTO findings (
             org_id, site_id, journey_id, fingerprint, category, severity, status,
             title, regressed, first_seen_at, last_seen_at, occurrence_count
           ) VALUES ($1,$2,$3,$4,$5,$6,'open',$7,false,now(),now(),1)
           RETURNING id`,
          [
            orgId,
            jobData.site_id,
            jobData.journey_id,
            problem.fingerprint,
            problem.category,
            problem.severity,
            problem.title,
          ],
        );
        const fId = ins.rows[0]?.id ?? '';
        await client.query(
          `INSERT INTO finding_occurrences (org_id, finding_id, run_id, run_step_id, detail, occurred_at)
           VALUES ($1,$2,$3,$4,$5::jsonb,now())`,
          [
            orgId,
            fId,
            runId,
            stepIdByIndex.get(problem.stepIndex) ?? null,
            JSON.stringify({
              message: problem.message,
              url: problem.url,
              stepIndex: problem.stepIndex,
              stepDescription: problem.stepDescription,
              stackTrace: problem.stackTrace ?? null,
            }),
          ],
        );
      } else {
        const regressed = prev.status === 'resolved';
        await client.query(
          `UPDATE findings
           SET status = CASE WHEN $2 THEN 'open' ELSE status END,
               regressed = CASE WHEN $2 THEN true ELSE regressed END,
               resolved_at = CASE WHEN $2 THEN NULL ELSE resolved_at END,
               last_seen_at = now(),
               occurrence_count = occurrence_count + 1
           WHERE id = $1`,
          [prev.id, regressed],
        );
        await client.query(
          `INSERT INTO finding_occurrences (org_id, finding_id, run_id, run_step_id, detail, occurred_at)
           VALUES ($1,$2,$3,$4,$5::jsonb,now())`,
          [
            orgId,
            prev.id,
            runId,
            stepIdByIndex.get(problem.stepIndex) ?? null,
            JSON.stringify({
              message: problem.message,
              url: problem.url,
              stepIndex: problem.stepIndex,
              stepDescription: problem.stepDescription,
              stackTrace: problem.stackTrace ?? null,
            }),
          ],
        );
      }
    }

    await client.query(
      `UPDATE runs
       SET status = $2,
           attempt = $3,
           flaky = $4,
           duration_ms = $5,
           error_message = $6,
           finished_at = now()
       WHERE id = $1`,
      [
        runId,
        summary.status,
        summary.attempt,
        summary.flaky,
        summary.durationMs,
        summary.errorMessage ?? null,
      ],
    );
  });
}

export interface RunnerWorkerHandle {
  close(): Promise<void>;
  dlqCount(): Promise<number>;
}

/**
 * Starts a BullMQ Worker consuming `runs` and moving exhausted failures to `runs-dlq`.
 */
export function startRunnerWorker(
  redisUrl: string,
  deps: ExecuteRunJobDeps,
  concurrency = 2,
): RunnerWorkerHandle {
  const workerConn = new Redis(redisUrl, { maxRetriesPerRequest: null });
  const dlqConn = new Redis(redisUrl, { maxRetriesPerRequest: null });
  const dlq = new Queue<{ runId: string; reason: string; failedAt: string }>(RUNS_DLQ_NAME, {
    connection: dlqConn,
  });

  const worker = new Worker<RunJobPayload>(
    RUNS_QUEUE_NAME,
    async (job: Job<RunJobPayload>) => {
      await executeRunJob(job.data.runId, deps);
    },
    { connection: workerConn, concurrency },
  );

  worker.on('failed', (job, err) => {
    if (!job) return;
    const maxAttempts = job.opts.attempts ?? 1;
    if (job.attemptsMade >= maxAttempts) {
      dlq
        .add(
          'dead-letter-run',
          {
            runId: job.data.runId,
            reason: err.message.slice(0, 300),
            failedAt: new Date().toISOString(),
          },
          { jobId: `dlq-${job.data.runId}` },
        )
        .catch(() => {
          process.stderr.write(`Failed to push run ${job.data.runId} to DLQ\n`);
        });
    }
  });

  return {
    async dlqCount(): Promise<number> {
      return dlq.getWaitingCount();
    },
    async close(): Promise<void> {
      await worker.close();
      await dlq.close();
      await workerConn.quit();
      await dlqConn.quit();
    },
  };
}

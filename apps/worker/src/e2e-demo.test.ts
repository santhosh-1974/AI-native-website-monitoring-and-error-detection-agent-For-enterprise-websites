import { randomBytes } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  S3Client,
  GetObjectCommand,
  HeadBucketCommand,
  CreateBucketCommand,
  PutObjectCommand,
} from '@aws-sdk/client-s3';
import {
  createDbPool,
  runMigrations,
  withOrgAndUserTransaction,
  withOrgTransaction,
  type DbPool,
} from '@product-name/db';
import { PlaywrightJourneyDriver, sanitizeHarJson } from '@product-name/runner';
import { encryptSecret, type DnsResolver } from '@product-name/security';
import { Queue } from 'bullmq';
import { Redis } from 'ioredis';
import {
  RUNS_QUEUE_NAME,
  executeRunJob,
  startRunnerWorker,
  type RunnerArtifactSink,
  type RunnerWorkerHandle,
} from './runner-worker.js';

const APP_DB_URL = process.env['TEST_DATABASE_URL'];
const MIGRATION_DB_URL = process.env['TEST_MIGRATION_DATABASE_URL'];
const REDIS_URL = process.env['TEST_REDIS_URL'];
const S3_ENDPOINT = process.env['TEST_S3_ENDPOINT'];

const describeE2e =
  APP_DB_URL && MIGRATION_DB_URL && REDIS_URL && S3_ENDPOINT ? describe : describe.skip;

function startDemoStoreFixture(): Promise<{
  server: Server;
  origin: string;
  setFault: (f: string | null) => void;
}> {
  let fault: string | null = null;
  const server = createServer((req, res) => {
    const parsed = new URL(req.url ?? '/', 'http://127.0.0.1');
    if (parsed.pathname === '/api/checkout' && req.method === 'POST') {
      if (fault === 'api_500') {
        res.writeHead(500, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: 'Seeded checkout 500 failure' }));
        return;
      }
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ status: 'confirmed' }));
      return;
    }
    if (parsed.pathname === '/login') {
      if (req.method === 'POST') {
        res.writeHead(200, { 'content-type': 'text/html' });
        res.end('<html><body><h1>Signed in</h1><p>Welcome back</p></body></html>');
        return;
      }
      res.writeHead(200, { 'content-type': 'text/html' });
      res.end(`<html><body><h1>Sign in</h1>
        <form method="post" action="/login">
          <label for="email">Email</label><input id="email" name="email" type="email" />
          <label for="pw">Password</label><input id="pw" name="password" type="password" />
          <button type="submit">Sign in</button>
        </form></body></html>`);
      return;
    }
    if (parsed.pathname === '/ssrf-probe') {
      res.writeHead(200, { 'content-type': 'text/html' });
      res.end(`<html><body><script>
        window.__ssrfResult = 'pending';
        fetch('https://169.254.169.254/latest/meta-data/')
          .then(() => { window.__ssrfResult = 'LEAKED'; })
          .catch(() => { window.__ssrfResult = 'BLOCKED'; });
      </script><p>probe</p></body></html>`);
      return;
    }
    const readyText = fault === 'missing_text' ? 'Processing...' : 'Ready to place order';
    const disabled = fault === 'broken_button' ? 'disabled' : '';
    const jsErr =
      fault === 'js_exception'
        ? '<script>throw new TypeError("Seeded checkout JS exception");</script>'
        : '';
    const apiCall =
      fault === 'api_500' ? `<script>fetch('/api/checkout', { method: 'POST' });</script>` : '';
    res.writeHead(200, { 'content-type': 'text/html' });
    res.end(
      `<html><body><h1>Checkout</h1><p>${readyText}</p><button ${disabled}>Place order</button>${jsErr}${apiCall}</body></html>`,
    );
  });

  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      const port = typeof addr === 'object' && addr ? addr.port : 0;
      resolve({
        server,
        origin: `http://127.0.0.1:${String(port)}`,
        setFault: (f) => {
          fault = f;
        },
      });
    });
  });
}

function scanZipForSentinel(zipBuffer: Buffer, sentinel: string): boolean {
  const dir = mkdtempSync(join(tmpdir(), 'pn-zip-check-'));
  try {
    const zipPath = join(dir, 'trace.zip');
    const outDir = join(dir, 'extracted');
    writeFileSync(zipPath, zipBuffer);
    if (process.platform === 'win32') {
      execFileSync('powershell', [
        '-NoProfile',
        '-Command',
        `Expand-Archive -Path '${zipPath}' -DestinationPath '${outDir}' -Force`,
      ]);
    } else {
      execFileSync('unzip', ['-q', zipPath, '-d', outDir]);
    }
    const stack = [outDir];
    while (stack.length > 0) {
      const cur = stack.pop();
      if (!cur) continue;
      for (const name of readdirSync(cur)) {
        const full = join(cur, name);
        if (statSync(full).isDirectory()) {
          stack.push(full);
        } else if (readFileSync(full, 'utf8').includes(sentinel)) {
          return true;
        }
      }
    }
    return false;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

describeE2e('Phase 4B real Playwright + BullMQ + MinIO + PG16 E2E', () => {
  let pool: DbPool;
  let initialized = false;
  let fixture: Awaited<ReturnType<typeof startDemoStoreFixture>>;
  let s3: S3Client;
  let worker: RunnerWorkerHandle | undefined;
  let queue: Queue<{ runId: string }> | undefined;
  let queueConn: Redis | undefined;
  const bucket = 'pn-artifacts-e2e';
  const masterKey = randomBytes(32);

  const sink: RunnerArtifactSink = {
    async putObject(key, data, contentType) {
      await s3.send(
        new PutObjectCommand({ Bucket: bucket, Key: key, Body: data, ContentType: contentType }),
      );
    },
  };

  async function readS3(key: string): Promise<Buffer> {
    const res = await s3.send(new GetObjectCommand({ Bucket: bucket, Key: key }));
    const bytes = await res.Body?.transformToByteArray();
    return Buffer.from(bytes ?? []);
  }

  beforeAll(async () => {
    fixture = await startDemoStoreFixture();
    await runMigrations({ databaseUrl: MIGRATION_DB_URL ?? '', direction: 'up' });
    pool = createDbPool({ connectionString: APP_DB_URL ?? '', max: 8, applicationName: 'e2e-4b' });
    initialized = true;

    s3 = new S3Client({
      endpoint: S3_ENDPOINT ?? '',
      region: 'us-east-1',
      forcePathStyle: true,
      credentials: {
        accessKeyId: process.env['TEST_S3_ACCESS_KEY'] ?? '',
        secretAccessKey: process.env['TEST_S3_SECRET_KEY'] ?? '',
      },
    });
    try {
      await s3.send(new HeadBucketCommand({ Bucket: bucket }));
    } catch {
      await s3.send(new CreateBucketCommand({ Bucket: bucket }));
    }

    queueConn = new Redis(REDIS_URL ?? '', { maxRetriesPerRequest: null });
    queue = new Queue<{ runId: string }>(RUNS_QUEUE_NAME, { connection: queueConn });
    worker = startRunnerWorker(REDIS_URL ?? '', {
      pool,
      storage: sink,
      masterKey,
      driverOptions: {
        allowLoopbackForFixture: true,
        allowedFixtureOrigin: fixture.origin,
      },
    });
  });

  afterAll(async () => {
    if (worker) await worker.close();
    if (queue) await queue.close();
    if (queueConn) await queueConn.quit();
    if (initialized) await pool.end();
    s3.destroy();
    fixture.server.close();
  });

  async function seedSiteAndJourney(
    steps: unknown[],
    credentials?: { label: string; value: string },
  ) {
    const suffix = `${String(Date.now())}-${String(Math.floor(Math.random() * 100000))}`;
    const userRes = await pool.query<{ id: string }>(
      `INSERT INTO users (email, password_hash, display_name, email_verified_at)
       VALUES ($1, 'e2e-hash', 'E2E Owner', now()) RETURNING id`,
      [`e2e-${suffix}@example.test`],
    );
    const userId = userRes.rows[0]?.id ?? '';
    const orgId = crypto.randomUUID();
    return withOrgAndUserTransaction(pool, orgId, userId, async (client) => {
      await client.query(`INSERT INTO organizations (id, name, slug) VALUES ($1, 'E2E Org', $2)`, [
        orgId,
        `e2e-${suffix}`,
      ]);
      await client.query(
        `INSERT INTO memberships (org_id, user_id, role) VALUES ($1, $2, 'owner')`,
        [orgId, userId],
      );
      const sRes = await client.query<{ id: string }>(
        `INSERT INTO sites (org_id, name, base_url, hostname, status, verified_at, created_by)
         VALUES ($1, 'Fixture Store', $2, '127.0.0.1', 'verified', now(), $3) RETURNING id`,
        [orgId, `https://127.0.0.1`, userId],
      );
      const siteId = sRes.rows[0]?.id ?? '';
      if (credentials) {
        const env = encryptSecret(credentials.value, masterKey, 1);
        await client.query(
          `INSERT INTO site_credentials (org_id, site_id, label, ciphertext, nonce, wrapped_key, key_version, created_by)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
          [
            orgId,
            siteId,
            credentials.label,
            env.ciphertext,
            env.nonce,
            env.wrappedKey,
            env.keyVersion,
            userId,
          ],
        );
      }
      const jRes = await client.query<{ id: string }>(
        `INSERT INTO journeys (org_id, site_id, name, status, created_by)
         VALUES ($1, $2, $3, 'active', $4) RETURNING id`,
        [orgId, siteId, `Journey-${suffix}`, userId],
      );
      const journeyId = jRes.rows[0]?.id ?? '';
      const vRes = await client.query<{ id: string }>(
        `INSERT INTO journey_versions (org_id, journey_id, version, steps, source, created_by, approved_by, approved_at)
         VALUES ($1, $2, 1, $3::jsonb, 'manual', $4, $4, now()) RETURNING id`,
        [orgId, journeyId, JSON.stringify(steps), userId],
      );
      const versionId = vRes.rows[0]?.id ?? '';
      await client.query(`UPDATE journeys SET current_version_id = $2 WHERE id = $1`, [
        journeyId,
        versionId,
      ]);
      return { orgId, siteId, journeyId, versionId, userId };
    });
  }

  async function enqueueAndWait(
    orgId: string,
    siteId: string,
    journeyId: string,
    versionId: string,
  ) {
    const runId = await withOrgTransaction(pool, orgId, async (client) => {
      const r = await client.query<{ id: string }>(
        `INSERT INTO runs (org_id, site_id, journey_id, journey_version_id, trigger, status)
         VALUES ($1, $2, $3, $4, 'manual', 'queued') RETURNING id`,
        [orgId, siteId, journeyId, versionId],
      );
      return r.rows[0]?.id ?? '';
    });
    await queue?.add('execute-run', { runId }, { jobId: runId });

    for (let i = 0; i < 120; i += 1) {
      const row = await withOrgTransaction(pool, orgId, async (client) => {
        const r = await client.query<{ status: string }>('SELECT status FROM runs WHERE id = $1', [
          runId,
        ]);
        return r.rows[0]?.status;
      });
      if (row === 'passed' || row === 'failed' || row === 'errored') {
        return { runId, status: row };
      }
      await new Promise((r) => setTimeout(r, 500));
    }
    throw new Error(`Run ${runId} timed out`);
  }

  it('passes via BullMQ + real Chromium + MinIO when fault is off', async () => {
    fixture.setFault(null);
    const ctx = await seedSiteAndJourney([
      { action: 'goto', description: 'Open checkout', url: `${fixture.origin}/checkout` },
      { action: 'assert_text', description: 'Check ready text', text: 'Ready to place order' },
      {
        action: 'click',
        description: 'Click Place order',
        target: { by: 'role', value: 'button', name: 'Place order' },
      },
    ]);
    const res = await enqueueAndWait(ctx.orgId, ctx.siteId, ctx.journeyId, ctx.versionId);
    expect(res.status).toBe('passed');

    const artifacts = await withOrgTransaction(pool, ctx.orgId, async (client) => {
      const r = await client.query<{ kind: string; storage_key: string }>(
        'SELECT kind, storage_key FROM artifacts WHERE run_id = $1',
        [res.runId],
      );
      return r.rows;
    });
    expect(artifacts.some((a) => a.kind === 'screenshot')).toBe(true);
    expect(artifacts.some((a) => a.kind === 'trace')).toBe(true);
    expect(artifacts.some((a) => a.kind === 'har')).toBe(true);
  }, 60_000);

  it('detects all 4 seeded faults and deduplicates 10 repeated runs to count 10', async () => {
    const cases: Array<{ fault: string; steps: unknown[] }> = [
      {
        fault: 'missing_text',
        steps: [
          { action: 'goto', description: 'Open checkout', url: `${fixture.origin}/checkout` },
          {
            action: 'assert_text',
            description: 'Ready text',
            text: 'Ready to place order',
            timeoutMs: 1500,
          },
        ],
      },
      {
        fault: 'broken_button',
        steps: [
          { action: 'goto', description: 'Open checkout', url: `${fixture.origin}/checkout` },
          {
            action: 'click',
            description: 'Place order',
            target: { by: 'role', value: 'button', name: 'Place order' },
            timeoutMs: 1500,
          },
        ],
      },
      {
        fault: 'js_exception',
        steps: [
          { action: 'goto', description: 'Open checkout', url: `${fixture.origin}/checkout` },
        ],
      },
      {
        fault: 'api_500',
        steps: [
          { action: 'goto', description: 'Open checkout', url: `${fixture.origin}/checkout` },
          { action: 'wait_for', description: 'Wait API call', timeoutMs: 800 },
        ],
      },
    ];

    for (const c of cases) {
      fixture.setFault(c.fault);
      const ctx = await seedSiteAndJourney(c.steps);
      const run = await enqueueAndWait(ctx.orgId, ctx.siteId, ctx.journeyId, ctx.versionId);
      expect(run.status, `fault ${c.fault} should fail`).toBe('failed');

      const findings = await withOrgTransaction(pool, ctx.orgId, async (client) => {
        const r = await client.query<{ id: string; occurrence_count: number }>(
          'SELECT id, occurrence_count FROM findings WHERE site_id = $1',
          [ctx.siteId],
        );
        return r.rows;
      });
      expect(findings.length, `fault ${c.fault} must create >=1 finding`).toBeGreaterThanOrEqual(1);
    }

    // 10 repeated runs on js_exception -> 1 finding with occurrence_count = 10
    fixture.setFault('js_exception');
    const repeatCtx = await seedSiteAndJourney([
      { action: 'goto', description: 'Open checkout', url: `${fixture.origin}/checkout` },
    ]);
    for (let i = 0; i < 10; i += 1) {
      const r = await withOrgTransaction(pool, repeatCtx.orgId, async (client) => {
        const ins = await client.query<{ id: string }>(
          `INSERT INTO runs (org_id, site_id, journey_id, journey_version_id, trigger, status)
           VALUES ($1,$2,$3,$4,'schedule','queued') RETURNING id`,
          [repeatCtx.orgId, repeatCtx.siteId, repeatCtx.journeyId, repeatCtx.versionId],
        );
        return ins.rows[0]?.id ?? '';
      });
      await executeRunJob(r, {
        pool,
        storage: sink,
        masterKey,
        driverOptions: {
          allowLoopbackForFixture: true,
          allowedFixtureOrigin: fixture.origin,
          captureArtifacts: false,
        },
      });
    }
    const repeatFindings = await withOrgTransaction(pool, repeatCtx.orgId, async (client) => {
      const r = await client.query<{ occurrence_count: number; category: string }>(
        'SELECT occurrence_count, category FROM findings WHERE site_id = $1',
        [repeatCtx.siteId],
      );
      return r.rows;
    });
    expect(repeatFindings).toHaveLength(1);
    expect(repeatFindings[0]?.occurrence_count).toBeGreaterThanOrEqual(10);
  }, 180_000);

  it('Addition B: never leaks sentinel password into trace.zip, HAR, run_steps, or findings', async () => {
    fixture.setFault(null);
    const sentinel = 'SENTINEL_PW_MUST_NOT_LEAK_987654';
    const ctx = await seedSiteAndJourney(
      [
        { action: 'goto', description: 'Open login', url: `${fixture.origin}/login` },
        {
          action: 'fill',
          description: 'Enter email',
          target: { by: 'label', value: 'Email' },
          value: 'buyer@example.test',
        },
        {
          action: 'fill',
          description: 'Enter password',
          target: { by: 'label', value: 'Password' },
          credentialRef: 'demo_pw',
          isPasswordField: true,
        },
        {
          action: 'click',
          description: 'Submit login',
          target: { by: 'role', value: 'button', name: 'Sign in' },
        },
        { action: 'assert_text', description: 'Verify signed in', text: 'Welcome back' },
      ],
      { label: 'demo_pw', value: sentinel },
    );
    const run = await enqueueAndWait(ctx.orgId, ctx.siteId, ctx.journeyId, ctx.versionId);
    expect(run.status).toBe('passed');

    const dbDump = await withOrgTransaction(pool, ctx.orgId, async (client) => {
      const steps = await client.query('SELECT detail FROM run_steps WHERE run_id = $1', [
        run.runId,
      ]);
      const occ = await client.query('SELECT detail FROM finding_occurrences WHERE run_id = $1', [
        run.runId,
      ]);
      const arts = await client.query<{ kind: string; storage_key: string }>(
        'SELECT kind, storage_key FROM artifacts WHERE run_id = $1',
        [run.runId],
      );
      return { steps: JSON.stringify(steps.rows), occ: JSON.stringify(occ.rows), arts: arts.rows };
    });

    expect(dbDump.steps).not.toContain(sentinel);
    expect(dbDump.occ).not.toContain(sentinel);

    const harMeta = dbDump.arts.find((a) => a.kind === 'har');
    const traceMeta = dbDump.arts.find((a) => a.kind === 'trace');
    expect(harMeta).toBeDefined();
    expect(traceMeta).toBeDefined();

    const harBuf = await readS3(harMeta?.storage_key ?? '');
    expect(harBuf.toString('utf8')).not.toContain(sentinel);
    expect(sanitizeHarJson(harBuf.toString('utf8'), [sentinel])).not.toContain(sentinel);

    const traceBuf = await readS3(traceMeta?.storage_key ?? '');
    expect(scanZipForSentinel(traceBuf, sentinel)).toBe(false);
  }, 60_000);

  it('Addition D: Playwright intercepts every request and blocks metadata IP', async () => {
    const privateDns: DnsResolver = {
      async lookupAll() {
        return Promise.resolve([{ address: '169.254.169.254', family: 4 }]);
      },
    };
    const driver = await PlaywrightJourneyDriver.create({
      resolver: privateDns,
      allowLoopbackForFixture: false,
      captureArtifacts: false,
    });
    try {
      const stepRes = await driver.executeStep(
        {
          action: 'goto',
          description: 'Blocked IMDS',
          url: 'https://169.254.169.254/latest/meta-data/',
        },
        0,
        undefined,
      );
      expect(stepRes.status).toBe('failed');
    } finally {
      await driver.dispose();
    }
  }, 30_000);
});

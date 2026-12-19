import { randomBytes } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import type { LlmProvider } from '@product-name/agent';
import { createDbPool, runMigrations, withOrgTransaction, type DbPool } from '@product-name/db';
import { computeFindingFingerprint } from '@product-name/runner';
import { verifyWebhookSignature, type DnsResolver } from '@product-name/security';
import { createApp } from './app.js';
import { MemoryEmailSender } from './email.js';
import {
  dispatchPendingNotifications,
  recordRunOutcome,
  runRetentionCleanup,
  scheduleDueRuns,
} from './engine.js';
import type { GitHubClient } from './findings-integrations.js';
import { MemoryRunQueue } from './journeys-runs.js';
import { MemoryArtifactStorage } from './storage.js';
import type { DnsTxtResolver } from './verification.js';

const APP_DB_URL = process.env['TEST_DATABASE_URL'];
const MIGRATION_DB_URL = process.env['TEST_MIGRATION_DATABASE_URL'];
const describeFlow = APP_DB_URL && MIGRATION_DB_URL ? describe : describe.skip;

function getCookie(headers: string[] | string | undefined, name: string): string {
  const list = Array.isArray(headers) ? headers : headers ? [headers] : [];
  for (const c of list) {
    if (c.startsWith(`${name}=`)) return c.slice(name.length + 1).split(';')[0] ?? '';
  }
  return '';
}

function extractToken(text: string): string {
  const m = /token=([^&\s]+)/.exec(text) ?? /\/invitations\/([^?\s]+)/.exec(text);
  if (!m?.[1]) throw new Error('missing token');
  return decodeURIComponent(m[1]);
}

describeFlow('end-to-end backend flows (Phases 4-10, US-05 to US-16)', () => {
  let pool: DbPool;
  let initialized = false;
  const masterKey = randomBytes(32);
  const emailSender = new MemoryEmailSender();
  const storage = new MemoryArtifactStorage();
  const runQueue = new MemoryRunQueue();
  const dnsRecords = new Map<string, string[]>();
  const mockDnsTxt: DnsTxtResolver = {
    async resolveTxtRecords(d) {
      return Promise.resolve(dnsRecords.get(d) ?? []);
    },
  };
  const publicDns: DnsResolver = {
    async lookupAll() {
      return Promise.resolve([{ address: '93.184.216.34', family: 4 }]);
    },
  };
  const mockLlm: LlmProvider = {
    async generate() {
      return Promise.resolve({
        text: JSON.stringify({
          summary: 'Checkout API returned 500.',
          probable_cause: 'Null payment intent on server.',
          confidence: 'high',
          suggested_actions: ['Validate cart total before charging.'],
          suggested_patch: null,
        }),
        tokensIn: 150,
        tokensOut: 80,
        model: 'mock-anthropic',
      });
    },
  };
  let ghIssuesCreated = 0;
  const mockGithub: GitHubClient = {
    async listRepos() {
      return Promise.resolve([{ fullName: 'acme/storefront', private: true }]);
    },
    async createIssue() {
      ghIssuesCreated += 1;
      return Promise.resolve({
        issueNumber: 42,
        issueUrl: 'https://github.com/acme/storefront/issues/42',
      });
    },
  };

  let app: ReturnType<typeof createApp>;

  async function signupLogin(prefix: string) {
    emailSender.clear();
    const email = `${prefix}-${String(Date.now())}-${String(Math.floor(Math.random() * 10000))}@example.test`;
    const password = 'ValidEnterprisePassword!99';
    await request(app).post('/api/v1/auth/signup').send({ email, password, displayName: prefix });
    const verifyTok = extractToken(emailSender.sent[0]?.text ?? '');
    await request(app).post('/api/v1/auth/verify-email').send({ token: verifyTok });
    const login = await request(app).post('/api/v1/auth/login').send({ email, password });
    const csrf = getCookie(login.headers['set-cookie'], 'pn_csrf');
    const cookies = [
      `pn_session=${getCookie(login.headers['set-cookie'], 'pn_session')}`,
      `pn_csrf=${csrf}`,
    ];
    return { email, cookies, csrf };
  }

  beforeAll(async () => {
    await runMigrations({ databaseUrl: MIGRATION_DB_URL ?? '', direction: 'up' });
    pool = createDbPool({
      connectionString: APP_DB_URL ?? '',
      max: 8,
      applicationName: 'flow-test',
    });
    initialized = true;
    app = createApp({
      pool,
      emailSender,
      dashboardOrigin: 'http://localhost:5173',
      isSecureEnv: false,
      masterKey,
      masterKeyVersion: 1,
      storage,
      runQueue,
      llmProvider: mockLlm,
      githubClient: mockGithub,
      dnsTxtResolver: mockDnsTxt,
      dnsResolver: publicDns,
    });
  });

  afterAll(async () => {
    if (initialized) await pool.end();
  });

  it('exercises journeys, approvals, credentials, runs, artifacts, findings dedup, auto-resolve, regression, AI analysis, webhooks, GitHub, scheduler, and retention', async () => {
    const owner = await signupLogin('flow-owner');
    const member = await signupLogin('flow-member');
    const viewer = await signupLogin('flow-viewer');
    const outsider = await signupLogin('flow-outsider');

    const orgRes = await request(app)
      .post('/api/v1/orgs')
      .set('Cookie', owner.cookies)
      .set('X-CSRF-Token', owner.csrf)
      .send({ name: 'Flow Enterprise' });
    const orgId = (orgRes.body as { id: string }).id;

    // Invite member and viewer
    for (const [u, role] of [
      [member, 'member'],
      [viewer, 'viewer'],
    ] as const) {
      emailSender.clear();
      await request(app)
        .post(`/api/v1/orgs/${orgId}/invitations`)
        .set('Cookie', owner.cookies)
        .set('X-CSRF-Token', owner.csrf)
        .send({ email: u.email, role });
      const tok = extractToken(emailSender.sent[0]?.text ?? '');
      await request(app)
        .post('/api/v1/invitations/accept')
        .set('Cookie', u.cookies)
        .set('X-CSRF-Token', u.csrf)
        .send({ token: tok });
    }

    // Add and verify site
    const hostname = `store-${String(Date.now())}.example.test`;
    const siteRes = await request(app)
      .post(`/api/v1/orgs/${orgId}/sites`)
      .set('Cookie', owner.cookies)
      .set('X-CSRF-Token', owner.csrf)
      .send({ name: 'Demo Store', baseUrl: `https://${hostname}` });
    const siteId = (siteRes.body as { id: string }).id;
    const chRes = await request(app)
      .post(`/api/v1/sites/${siteId}/verification`)
      .set('Cookie', owner.cookies)
      .set('X-CSRF-Token', owner.csrf)
      .send({ method: 'dns_txt' });
    const ch = chRes.body as { instructions: { name: string; value: string } };
    dnsRecords.set(ch.instructions.name, [ch.instructions.value]);
    await request(app)
      .post(`/api/v1/sites/${siteId}/verification/check`)
      .set('Cookie', owner.cookies)
      .set('X-CSRF-Token', owner.csrf);

    // Credentials are write-only and never returned
    const credSave = await request(app)
      .post(`/api/v1/sites/${siteId}/credentials`)
      .set('Cookie', owner.cookies)
      .set('X-CSRF-Token', owner.csrf)
      .send({ label: 'checkout_password', value: 'SUPER_SECRET_STORE_PW' });
    expect(credSave.status).toBe(201);
    const credList = await request(app)
      .get(`/api/v1/sites/${siteId}/credentials`)
      .set('Cookie', owner.cookies);
    expect(JSON.stringify(credList.body)).not.toContain('SUPER_SECRET_STORE_PW');

    // Member creates journey with same-host steps; off-site goto rejected
    const badJourney = await request(app)
      .post(`/api/v1/sites/${siteId}/journeys`)
      .set('Cookie', member.cookies)
      .set('X-CSRF-Token', member.csrf)
      .send({
        name: 'Bad offsite',
        steps: [{ action: 'goto', description: 'Evil', url: 'https://evil.example.test/' }],
      });
    expect(badJourney.status).toBe(400);

    const jRes = await request(app)
      .post(`/api/v1/sites/${siteId}/journeys`)
      .set('Cookie', member.cookies)
      .set('X-CSRF-Token', member.csrf)
      .send({
        name: 'Checkout flow',
        steps: [
          { action: 'goto', description: 'Open checkout', url: `https://${hostname}/checkout` },
          { action: 'assert_text', description: 'Ready text', text: 'Ready to place order' },
        ],
      });
    expect(jRes.status).toBe(201);
    const journeyId = (jRes.body as { id: string; latestVersionId: string }).id;
    const versionId = (jRes.body as { latestVersionId: string }).latestVersionId;

    // Member cannot approve version (403); owner approves (200)
    const memberApprove = await request(app)
      .post(`/api/v1/journey-versions/${versionId}/approve`)
      .set('Cookie', member.cookies)
      .set('X-CSRF-Token', member.csrf);
    expect(memberApprove.status).toBe(403);

    const ownerApprove = await request(app)
      .post(`/api/v1/journey-versions/${versionId}/approve`)
      .set('Cookie', owner.cookies)
      .set('X-CSRF-Token', owner.csrf);
    expect(ownerApprove.status).toBe(200);

    // Enable schedule
    await request(app)
      .patch(`/api/v1/journeys/${journeyId}`)
      .set('Cookie', member.cookies)
      .set('X-CSRF-Token', member.csrf)
      .send({ scheduleMinutes: 5 });

    // Alert rule: SSRF blocks private webhook; public webhook returns signing secret once
    const badWebhook = await request(app)
      .post(`/api/v1/orgs/${orgId}/alert-rules`)
      .set('Cookie', owner.cookies)
      .set('X-CSRF-Token', owner.csrf)
      .send({
        minSeverity: 'high',
        channel: 'webhook',
        target: 'https://127.0.0.1/hook',
      });
    expect(badWebhook.status).toBe(400);

    const ruleRes = await request(app)
      .post(`/api/v1/orgs/${orgId}/alert-rules`)
      .set('Cookie', owner.cookies)
      .set('X-CSRF-Token', owner.csrf)
      .send({
        siteId,
        minSeverity: 'high',
        channel: 'webhook',
        target: 'https://hooks.example.test/alerts',
      });
    expect(ruleRes.status).toBe(201);
    const webhookSecret = (ruleRes.body as { signingSecretOnce: string }).signingSecretOnce;
    expect(webhookSecret.startsWith('whsec_')).toBe(true);

    // Run now + duplicate click dedup
    const run1Res = await request(app)
      .post(`/api/v1/journeys/${journeyId}/runs`)
      .set('Cookie', member.cookies)
      .set('X-CSRF-Token', member.csrf)
      .send({ idempotencyKey: 'click-1' });
    expect(run1Res.status).toBe(201);
    const run1Id = (run1Res.body as { id: string }).id;

    const dupRun = await request(app)
      .post(`/api/v1/journeys/${journeyId}/runs`)
      .set('Cookie', member.cookies)
      .set('X-CSRF-Token', member.csrf)
      .send({});
    expect((dupRun.body as { deduplicated: boolean }).deduplicated).toBe(true);

    // Scheduler skips active run
    const skipped = await withOrgTransaction(pool, orgId, async (client) =>
      scheduleDueRuns(client, orgId),
    );
    expect(skipped).toHaveLength(0);

    // Artifact permissions: viewer gets screenshot (200), blocked from trace (403); outsider gets 404
    const artIds = await withOrgTransaction(pool, orgId, async (client) => {
      const s = await client.query<{ id: string }>(
        `INSERT INTO artifacts (org_id, run_id, kind, storage_key, content_type, size_bytes, expires_at)
         VALUES ($1, $2, 'screenshot', $3, 'image/png', 100, now() + interval '1 day') RETURNING id`,
        [orgId, run1Id, `orgs/${orgId}/runs/${run1Id}/shot.png`],
      );
      const t = await client.query<{ id: string }>(
        `INSERT INTO artifacts (org_id, run_id, kind, storage_key, content_type, size_bytes, expires_at)
         VALUES ($1, $2, 'trace', $3, 'application/zip', 200, now() + interval '1 day') RETURNING id`,
        [orgId, run1Id, `orgs/${orgId}/runs/${run1Id}/trace.zip`],
      );
      return { shotId: s.rows[0]?.id ?? '', traceId: t.rows[0]?.id ?? '' };
    });
    expect(
      (
        await request(app)
          .post(`/api/v1/artifacts/${artIds.shotId}/link`)
          .set('Cookie', viewer.cookies)
          .set('X-CSRF-Token', viewer.csrf)
      ).status,
    ).toBe(200);
    expect(
      (
        await request(app)
          .post(`/api/v1/artifacts/${artIds.traceId}/link`)
          .set('Cookie', viewer.cookies)
          .set('X-CSRF-Token', viewer.csrf)
      ).status,
    ).toBe(403);
    expect(
      (
        await request(app)
          .post(`/api/v1/artifacts/${artIds.traceId}/link`)
          .set('Cookie', outsider.cookies)
          .set('X-CSRF-Token', outsider.csrf)
      ).status,
    ).toBe(404);

    // Record failure -> 1 finding; repeat 9 more times -> still 1 finding with count 10
    const fp = computeFindingFingerprint({
      siteId,
      category: 'http_error',
      message: 'Checkout 500 error',
      url: `https://${hostname}/api/checkout`,
      stepSignature: 'Ready text',
    });
    const problem = {
      category: 'http_error' as const,
      severity: 'critical' as const,
      title: 'HTTP 500: Checkout 500 error',
      message: 'Checkout 500 error',
      url: `https://${hostname}/api/checkout`,
      stepIndex: 1,
      stepDescription: 'Ready text',
      fingerprint: fp,
      responseStatus: 500,
    };

    const out1 = await withOrgTransaction(pool, orgId, async (client) =>
      recordRunOutcome(client, {
        orgId,
        siteId,
        journeyId,
        runId: run1Id,
        status: 'failed',
        flaky: false,
        durationMs: 1200,
        problems: [problem],
      }),
    );
    const findingId = out1.findingIds[0] ?? '';

    for (let i = 0; i < 9; i += 1) {
      await withOrgTransaction(pool, orgId, async (client) => {
        const r = await client.query<{ id: string }>(
          `INSERT INTO runs (org_id, site_id, journey_id, journey_version_id, trigger, status)
           VALUES ($1,$2,$3,$4,'schedule','queued') RETURNING id`,
          [orgId, siteId, journeyId, versionId],
        );
        await recordRunOutcome(client, {
          orgId,
          siteId,
          journeyId,
          runId: r.rows[0]?.id ?? '',
          status: 'failed',
          flaky: false,
          durationMs: 1000,
          problems: [problem],
        });
      });
    }

    const findingsList = await request(app)
      .get(`/api/v1/sites/${siteId}/findings?status=open`)
      .set('Cookie', viewer.cookies);
    const fItems = (findingsList.body as { items: Array<{ id: string; occurrenceCount: number }> })
      .items;
    expect(fItems).toHaveLength(1);
    expect(fItems[0]?.occurrenceCount).toBe(10);

    // Webhook delivery signs payload with HMAC-SHA256
    let receivedSig = '';
    let receivedBody = '';
    const webhookResult = await withOrgTransaction(pool, orgId, async (client) =>
      dispatchPendingNotifications(client, orgId, {
        emailSender,
        masterKey,
        dnsResolver: publicDns,
        fetchImpl: async (_url, init) => {
          receivedSig = (init?.headers as Record<string, string>)['x-product-signature'] ?? '';
          receivedBody = typeof init?.body === 'string' ? init.body : '';
          return Promise.resolve(new Response('ok', { status: 200 }));
        },
      }),
    );
    expect(webhookResult.sent).toBe(1);
    expect(verifyWebhookSignature(webhookSecret, receivedSig, receivedBody)).toBe(true);

    // 3 consecutive passing runs auto-resolve the finding (Decision D-10)
    for (let i = 0; i < 3; i += 1) {
      await withOrgTransaction(pool, orgId, async (client) => {
        const r = await client.query<{ id: string }>(
          `INSERT INTO runs (org_id, site_id, journey_id, journey_version_id, trigger, status)
           VALUES ($1,$2,$3,$4,'schedule','queued') RETURNING id`,
          [orgId, siteId, journeyId, versionId],
        );
        await recordRunOutcome(client, {
          orgId,
          siteId,
          journeyId,
          runId: r.rows[0]?.id ?? '',
          status: 'passed',
          flaky: false,
          durationMs: 800,
          problems: [],
        });
      });
    }
    const resolvedDetail = await request(app)
      .get(`/api/v1/findings/${findingId}`)
      .set('Cookie', viewer.cookies);
    expect((resolvedDetail.body as { status: string }).status).toBe('resolved');

    // Reappearing after resolution reopens and marks regressed
    await withOrgTransaction(pool, orgId, async (client) => {
      const r = await client.query<{ id: string }>(
        `INSERT INTO runs (org_id, site_id, journey_id, journey_version_id, trigger, status)
         VALUES ($1,$2,$3,$4,'schedule','queued') RETURNING id`,
        [orgId, siteId, journeyId, versionId],
      );
      await recordRunOutcome(client, {
        orgId,
        siteId,
        journeyId,
        runId: r.rows[0]?.id ?? '',
        status: 'failed',
        flaky: false,
        durationMs: 900,
        problems: [problem],
      });
    });
    const regressedDetail = await request(app)
      .get(`/api/v1/findings/${findingId}`)
      .set('Cookie', viewer.cookies);
    expect((regressedDetail.body as { status: string; regressed: boolean }).status).toBe('open');
    expect((regressedDetail.body as { regressed: boolean }).regressed).toBe(true);

    // AI analysis returns structured triage with disclaimer
    const aiRes = await request(app)
      .post(`/api/v1/findings/${findingId}/analysis`)
      .set('Cookie', member.cookies)
      .set('X-CSRF-Token', member.csrf);
    expect(aiRes.status).toBe(201);
    expect((aiRes.body as { disclaimer: string }).disclaimer).toContain('AI suggestion');

    // Connect GitHub App and create idempotent issue (outsider gets 404)
    await request(app)
      .post(`/api/v1/orgs/${orgId}/integrations/github`)
      .set('Cookie', owner.cookies)
      .set('X-CSRF-Token', owner.csrf)
      .send({
        installationId: '12345',
        token: 'ghs_synthetic_install_token_value',
        selectedRepos: ['acme/storefront'],
      });

    expect(
      (
        await request(app)
          .post(`/api/v1/findings/${findingId}/github-issue`)
          .set('Cookie', outsider.cookies)
          .set('X-CSRF-Token', outsider.csrf)
          .send({ repoFullName: 'acme/storefront' })
      ).status,
    ).toBe(404);

    const gh1 = await request(app)
      .post(`/api/v1/findings/${findingId}/github-issue`)
      .set('Cookie', member.cookies)
      .set('X-CSRF-Token', member.csrf)
      .send({ repoFullName: 'acme/storefront' });
    const gh2 = await request(app)
      .post(`/api/v1/findings/${findingId}/github-issue`)
      .set('Cookie', member.cookies)
      .set('X-CSRF-Token', member.csrf)
      .send({ repoFullName: 'acme/storefront' });
    expect(gh1.status).toBe(201);
    expect(gh2.status).toBe(200);
    expect((gh2.body as { alreadyExisted: boolean }).alreadyExisted).toBe(true);
    expect(ghIssuesCreated).toBe(1);

    // Retention cleanup runs cleanly
    const cleanup = await withOrgTransaction(pool, orgId, async (client) =>
      runRetentionCleanup(client),
    );
    expect(cleanup.artifactsDeleted).toBeGreaterThanOrEqual(0);
  });
});

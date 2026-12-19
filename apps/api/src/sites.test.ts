import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import { createDbPool, runMigrations, withOrgTransaction, type DbPool } from '@product-name/db';
import { createApp } from './app.js';
import { MemoryEmailSender } from './email.js';
import { assertSiteVerified } from './sites.js';
import { MemoryArtifactStorage } from './storage.js';
import type { DnsTxtResolver } from './verification.js';

const APP_DB_URL = process.env['TEST_DATABASE_URL'];
const MIGRATION_DB_URL = process.env['TEST_MIGRATION_DATABASE_URL'];
const describeSites = APP_DB_URL && MIGRATION_DB_URL ? describe : describe.skip;

function getCookie(headers: string[] | string | undefined, name: string): string {
  const list = Array.isArray(headers) ? headers : headers ? [headers] : [];
  for (const c of list) {
    if (c.startsWith(`${name}=`)) return c.slice(name.length + 1).split(';')[0] ?? '';
  }
  return '';
}

function extractToken(text: string): string {
  const m = /token=([^&\s]+)/.exec(text);
  if (!m?.[1]) throw new Error('missing token');
  return decodeURIComponent(m[1]);
}

describeSites('apps/api sites and domain verification (US-03, US-04, US-16)', () => {
  let pool: DbPool;
  let initialized = false;
  const emailSender = new MemoryEmailSender();
  const storage = new MemoryArtifactStorage();
  const dnsRecords = new Map<string, string[]>();
  const mockDnsTxt: DnsTxtResolver = {
    async resolveTxtRecords(domain) {
      return Promise.resolve(dnsRecords.get(domain) ?? []);
    },
  };
  let app: ReturnType<typeof createApp>;

  async function signupAndLogin(prefix: string) {
    emailSender.clear();
    const email = `${prefix}-${String(Date.now())}@example.test`;
    const password = 'ValidEnterprisePassword!12';
    await request(app).post('/api/v1/auth/signup').send({
      email,
      password,
      displayName: prefix,
    });
    const token = extractToken(emailSender.sent[0]?.text ?? '');
    await request(app).post('/api/v1/auth/verify-email').send({ token });
    const login = await request(app).post('/api/v1/auth/login').send({ email, password });
    const csrf = getCookie(login.headers['set-cookie'], 'pn_csrf');
    const cookies = [
      `pn_session=${getCookie(login.headers['set-cookie'], 'pn_session')}`,
      `pn_csrf=${csrf}`,
    ];
    const org = await request(app)
      .post('/api/v1/orgs')
      .set('Cookie', cookies)
      .set('X-CSRF-Token', csrf)
      .send({ name: `${prefix} Org` });
    return { orgId: (org.body as { id: string }).id, cookies, csrf };
  }

  beforeAll(async () => {
    await runMigrations({ databaseUrl: MIGRATION_DB_URL ?? '', direction: 'up' });
    pool = createDbPool({
      connectionString: APP_DB_URL ?? '',
      max: 6,
      applicationName: 'sites-test',
    });
    initialized = true;
    app = createApp({
      pool,
      emailSender,
      dashboardOrigin: 'http://localhost:5173',
      isSecureEnv: false,
      storage,
      dnsTxtResolver: mockDnsTxt,
    });
  });

  afterAll(async () => {
    if (initialized) await pool.end();
  });

  it('rejects unsafe URLs, enforces assertSiteVerified, verifies via DNS TXT, isolates tenants, and deletes site', async () => {
    const userA = await signupAndLogin('site-owner-a');
    const userB = await signupAndLogin('site-owner-b');

    // SSRF and http URLs rejected on site creation
    for (const bad of [
      'http://shop.example.com',
      'https://127.0.0.1',
      'https://169.254.169.254',
      'https://localhost',
    ]) {
      const res = await request(app)
        .post(`/api/v1/orgs/${userA.orgId}/sites`)
        .set('Cookie', userA.cookies)
        .set('X-CSRF-Token', userA.csrf)
        .send({ name: 'Bad', baseUrl: bad });
      expect(res.status).toBe(400);
    }

    // Create valid site (pending_verification)
    const hostname = `shop-${String(Date.now())}.example.test`;
    const created = await request(app)
      .post(`/api/v1/orgs/${userA.orgId}/sites`)
      .set('Cookie', userA.cookies)
      .set('X-CSRF-Token', userA.csrf)
      .send({ name: 'Demo Store', baseUrl: `https://${hostname}` });
    expect(created.status).toBe(201);
    const siteId = (created.body as { id: string; status: string }).id;
    expect((created.body as { status: string }).status).toBe('pending_verification');

    // Duplicate hostname rejected
    const dup = await request(app)
      .post(`/api/v1/orgs/${userA.orgId}/sites`)
      .set('Cookie', userA.cookies)
      .set('X-CSRF-Token', userA.csrf)
      .send({ name: 'Dup Store', baseUrl: `https://${hostname}` });
    expect(dup.status).toBe(409);

    // assertSiteVerified throws SITE_NOT_VERIFIED
    await expect(
      withOrgTransaction(pool, userA.orgId, async (client) => assertSiteVerified(client, siteId)),
    ).rejects.toMatchObject({ status: 409, subcode: 'SITE_NOT_VERIFIED' });

    // Cross-tenant GET/DELETE returns 404
    expect(
      (await request(app).get(`/api/v1/sites/${siteId}`).set('Cookie', userB.cookies)).status,
    ).toBe(404);
    expect(
      (
        await request(app)
          .delete(`/api/v1/sites/${siteId}`)
          .set('Cookie', userB.cookies)
          .set('X-CSRF-Token', userB.csrf)
      ).status,
    ).toBe(404);

    // Generate DNS TXT verification token
    const challenge = await request(app)
      .post(`/api/v1/sites/${siteId}/verification`)
      .set('Cookie', userA.cookies)
      .set('X-CSRF-Token', userA.csrf)
      .send({ method: 'dns_txt' });
    expect(challenge.status).toBe(201);
    const challengeBody = challenge.body as {
      token: string;
      instructions: { name: string; value: string };
    };

    // Check before record exists -> not verified yet
    const failCheck = await request(app)
      .post(`/api/v1/sites/${siteId}/verification/check`)
      .set('Cookie', userA.cookies)
      .set('X-CSRF-Token', userA.csrf);
    expect(failCheck.status).toBe(200);
    expect((failCheck.body as { verified: boolean }).verified).toBe(false);

    // Publish TXT record and verify
    dnsRecords.set(challengeBody.instructions.name, [challengeBody.instructions.value]);
    const okCheck = await request(app)
      .post(`/api/v1/sites/${siteId}/verification/check`)
      .set('Cookie', userA.cookies)
      .set('X-CSRF-Token', userA.csrf);
    expect(okCheck.status).toBe(200);
    expect((okCheck.body as { verified: boolean }).verified).toBe(true);

    // Now assertSiteVerified passes
    const verified = await withOrgTransaction(pool, userA.orgId, async (client) =>
      assertSiteVerified(client, siteId),
    );
    expect(verified.status).toBe('verified');

    // Pause blocks assertSiteVerified again
    await request(app)
      .patch(`/api/v1/sites/${siteId}`)
      .set('Cookie', userA.cookies)
      .set('X-CSRF-Token', userA.csrf)
      .send({ status: 'paused' });
    await expect(
      withOrgTransaction(pool, userA.orgId, async (client) => assertSiteVerified(client, siteId)),
    ).rejects.toMatchObject({ status: 409, subcode: 'SITE_NOT_VERIFIED' });

    // Store synthetic artifact and confirm delete cleans it up
    const artifactKey = `orgs/${userA.orgId}/sites/${siteId}/shot.png`;
    await storage.putObject(artifactKey, Buffer.from('png'), 'image/png');
    const del = await request(app)
      .delete(`/api/v1/sites/${siteId}`)
      .set('Cookie', userA.cookies)
      .set('X-CSRF-Token', userA.csrf);
    expect(del.status).toBe(204);
    expect(await storage.getObject(artifactKey)).toBeNull();
  });
});

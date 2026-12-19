import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  LastOwnerError,
  assertUuid,
  createDbPool,
  lookupOrgIdForFinding,
  lookupOrgIdForJourney,
  lookupOrgIdForRun,
  lookupOrgIdForSite,
  removeMemberGuarded,
  runMigrations,
  seedDevelopmentData,
  updateMemberRoleGuarded,
  withOrgAndUserTransaction,
  withOrgTransaction,
  withTransaction,
  withUserTransaction,
  type DbPool,
} from './index.js';

const APP_DB_URL = process.env['TEST_DATABASE_URL'];
const MIGRATION_DB_URL = process.env['TEST_MIGRATION_DATABASE_URL'];

const describeDb = APP_DB_URL && MIGRATION_DB_URL ? describe : describe.skip;

describe('packages/db identifier validation', () => {
  it('accepts valid UUIDs and lowercases them', () => {
    expect(assertUuid('00000000-0000-4000-8000-00000000000A', 'test')).toBe(
      '00000000-0000-4000-8000-00000000000a',
    );
  });

  it('rejects non-UUID values before querying', () => {
    expect(() => assertUuid("'; DROP TABLE sites; --", 'org_id')).toThrow();
    expect(() => assertUuid('not-a-uuid', 'site_id')).toThrow();
  });
});

describeDb('packages/db PostgreSQL RLS and boundary suite', () => {
  let pool: DbPool;
  let initialized = false;
  let ownerA: string;
  let ownerB: string;
  let orgA: string;
  let orgB: string;
  let siteA: string;
  let journeyA: string;
  let versionA: string;
  let runA: string;
  let findingA: string;

  beforeAll(async () => {
    await runMigrations({
      databaseUrl: MIGRATION_DB_URL ?? '',
      direction: 'up',
      verbose: false,
    });

    pool = createDbPool({
      connectionString: APP_DB_URL ?? '',
      max: 6,
      applicationName: 'rls-test',
    });
    initialized = true;

    const userARes = await pool.query<{ id: string }>(
      `INSERT INTO users (email, password_hash, display_name, email_verified_at)
       VALUES ('a-owner@example.test', 'hash-a', 'Owner A', now())
       ON CONFLICT (email) DO UPDATE SET display_name = EXCLUDED.display_name
       RETURNING id`,
    );
    ownerA = userARes.rows[0]?.id ?? '';

    const userBRes = await pool.query<{ id: string }>(
      `INSERT INTO users (email, password_hash, display_name, email_verified_at)
       VALUES ('b-owner@example.test', 'hash-b', 'Owner B', now())
       ON CONFLICT (email) DO UPDATE SET display_name = EXCLUDED.display_name
       RETURNING id`,
    );
    ownerB = userBRes.rows[0]?.id ?? '';

    orgA = '11111111-1111-4111-8111-111111111111';
    orgB = '22222222-2222-4222-8222-222222222222';

    await withOrgAndUserTransaction(pool, orgA, ownerA, async (client) => {
      await client.query(
        `INSERT INTO organizations (id, name, slug) VALUES ($1, 'Org A', 'org-a-test')
         ON CONFLICT (slug) DO NOTHING`,
        [orgA],
      );
      await client.query(
        `INSERT INTO memberships (org_id, user_id, role) VALUES ($1, $2, 'owner')
         ON CONFLICT (org_id, user_id) DO NOTHING`,
        [orgA, ownerA],
      );
      const siteRes = await client.query<{ id: string }>(
        `INSERT INTO sites (org_id, name, base_url, hostname, status, verified_at, created_by)
         VALUES ($1, 'Site A', 'https://a.example.test', 'a.example.test', 'verified', now(), $2)
         ON CONFLICT (org_id, hostname) DO UPDATE SET name = EXCLUDED.name
         RETURNING id`,
        [orgA, ownerA],
      );
      siteA = siteRes.rows[0]?.id ?? '';

      const journeyRes = await client.query<{ id: string }>(
        `INSERT INTO journeys (org_id, site_id, name, status, created_by)
         VALUES ($1, $2, 'Checkout A', 'active', $3)
         ON CONFLICT (site_id, name) DO UPDATE SET status = 'active'
         RETURNING id`,
        [orgA, siteA, ownerA],
      );
      journeyA = journeyRes.rows[0]?.id ?? '';

      const verRes = await client.query<{ id: string }>(
        `INSERT INTO journey_versions (org_id, journey_id, version, steps, source, created_by, approved_by, approved_at)
         VALUES ($1, $2, 1, '[{"action":"goto","url":"https://a.example.test/"}]'::jsonb, 'manual', $3, $3, now())
         ON CONFLICT (journey_id, version) DO UPDATE SET source = 'manual'
         RETURNING id`,
        [orgA, journeyA, ownerA],
      );
      versionA = verRes.rows[0]?.id ?? '';

      const runRes = await client.query<{ id: string }>(
        `INSERT INTO runs (org_id, site_id, journey_id, journey_version_id, trigger, triggered_by, status)
         VALUES ($1, $2, $3, $4, 'manual', $5, 'failed')
         RETURNING id`,
        [orgA, siteA, journeyA, versionA, ownerA],
      );
      runA = runRes.rows[0]?.id ?? '';

      const findingRes = await client.query<{ id: string }>(
        `INSERT INTO findings (org_id, site_id, journey_id, fingerprint, category, severity, title, first_seen_at, last_seen_at)
         VALUES ($1, $2, $3, 'fp-test-a', 'http_error', 'high', 'Checkout 500', now(), now())
         ON CONFLICT (site_id, fingerprint) DO UPDATE SET title = EXCLUDED.title
         RETURNING id`,
        [orgA, siteA, journeyA],
      );
      findingA = findingRes.rows[0]?.id ?? '';

      await client.query(
        `INSERT INTO audit_logs (org_id, actor_user_id, action, target_type, target_id)
         VALUES ($1, $2, 'site.verified', 'site', $3)`,
        [orgA, ownerA, siteA],
      );
    });

    await withOrgAndUserTransaction(pool, orgB, ownerB, async (client) => {
      await client.query(
        `INSERT INTO organizations (id, name, slug) VALUES ($1, 'Org B', 'org-b-test')
         ON CONFLICT (slug) DO NOTHING`,
        [orgB],
      );
      await client.query(
        `INSERT INTO memberships (org_id, user_id, role) VALUES ($1, $2, 'owner')
         ON CONFLICT (org_id, user_id) DO NOTHING`,
        [orgB, ownerB],
      );
    });
  });

  afterAll(async () => {
    if (initialized) {
      await pool.end();
    }
  });

  it('enforces least-privilege flags on app_user and FORCE RLS on all tenant tables', async () => {
    const roleRes = await pool.query<{
      rolsuper: boolean;
      rolbypassrls: boolean;
      rolcreatedb: boolean;
      rolcreaterole: boolean;
    }>(
      `SELECT rolsuper, rolbypassrls, rolcreatedb, rolcreaterole
       FROM pg_roles WHERE rolname = current_user`,
    );
    expect(roleRes.rows[0]).toEqual({
      rolsuper: false,
      rolbypassrls: false,
      rolcreatedb: false,
      rolcreaterole: false,
    });

    const tenantTables = [
      'organizations',
      'memberships',
      'invitations',
      'sites',
      'site_verifications',
      'site_credentials',
      'journeys',
      'journey_versions',
      'runs',
      'run_steps',
      'artifacts',
      'findings',
      'finding_occurrences',
      'ai_analyses',
      'integrations',
      'github_links',
      'alert_rules',
      'notifications',
      'audit_logs',
    ];
    const rlsRes = await pool.query<{
      relname: string;
      relrowsecurity: boolean;
      relforcerowsecurity: boolean;
    }>(
      `SELECT relname, relrowsecurity, relforcerowsecurity
       FROM pg_class
       WHERE relnamespace = 'public'::regnamespace
         AND relname = ANY($1::text[])`,
      [tenantTables],
    );
    expect(rlsRes.rows).toHaveLength(tenantTables.length);
    for (const row of rlsRes.rows) {
      expect(row.relrowsecurity, `${row.relname} must ENABLE RLS`).toBe(true);
      expect(row.relforcerowsecurity, `${row.relname} must FORCE RLS`).toBe(true);
    }
  });

  it('denies by default when app.current_org_id is missing', async () => {
    const sites = await withTransaction(pool, async (client) => {
      return client.query('SELECT id FROM sites');
    });
    const findings = await withTransaction(pool, async (client) => {
      return client.query('SELECT id FROM findings');
    });
    expect(sites.rows).toHaveLength(0);
    expect(findings.rows).toHaveLength(0);
  });

  it('isolates reads and blocks cross-tenant writes with WITH CHECK', async () => {
    const rows = await withOrgTransaction(pool, orgB, async (client) => {
      const s = await client.query('SELECT id FROM sites WHERE id = $1', [siteA]);
      const j = await client.query('SELECT id FROM journeys WHERE id = $1', [journeyA]);
      const r = await client.query('SELECT id FROM runs WHERE id = $1', [runA]);
      const f = await client.query('SELECT id FROM findings WHERE id = $1', [findingA]);
      return s.rows.length + j.rows.length + r.rows.length + f.rows.length;
    });
    expect(rows).toBe(0);

    await expect(
      withOrgTransaction(pool, orgB, async (client) => {
        await client.query(
          `INSERT INTO sites (org_id, name, base_url, hostname, status, created_by)
           VALUES ($1, 'Spoofed', 'https://spoof.example.test', 'spoof.example.test', 'pending_verification', $2)`,
          [orgA, ownerB],
        );
      }),
    ).rejects.toThrow(/row-level security/i);
  });

  it('blocks a user from inserting themselves into an existing org via memberships policy', async () => {
    await expect(
      withUserTransaction(pool, ownerB, async (client) => {
        await client.query(
          `INSERT INTO memberships (org_id, user_id, role) VALUES ($1, $2, 'owner')`,
          [orgA, ownerB],
        );
      }),
    ).rejects.toThrow(/row-level security/i);
  });

  it('resets transaction-local app.current_org_id after commit', async () => {
    await withOrgTransaction(pool, orgA, async (client) => {
      const seen = await client.query('SELECT id FROM sites WHERE id = $1', [siteA]);
      expect(seen.rows).toHaveLength(1);
    });
    const after = await pool.query<{ setting: string | null }>(
      "SELECT current_setting('app.current_org_id', true) AS setting",
    );
    expect(after.rows[0]?.setting ?? '').toBe('');
  });

  it('forbids updating steps on an approved journey version', async () => {
    await expect(
      withOrgTransaction(pool, orgA, async (client) => {
        await client.query(
          `UPDATE journey_versions
           SET steps = '[{"action":"goto","url":"https://a.example.test/changed"}]'::jsonb
           WHERE id = $1`,
          [versionA],
        );
      }),
    ).rejects.toThrow(/immutable/i);
  });

  it('forbids app_user from updating or deleting audit_logs', async () => {
    await expect(
      withOrgTransaction(pool, orgA, async (client) => {
        await client.query(`UPDATE audit_logs SET action = 'tampered'`);
      }),
    ).rejects.toThrow(/permission denied/i);

    await expect(
      withOrgTransaction(pool, orgA, async (client) => {
        await client.query(`DELETE FROM audit_logs`);
      }),
    ).rejects.toThrow(/permission denied/i);
  });

  it('prevents removing or demoting the last owner', async () => {
    await expect(
      withOrgTransaction(pool, orgA, async (client) => {
        await updateMemberRoleGuarded(client, orgA, ownerA, 'admin');
      }),
    ).rejects.toThrow(LastOwnerError);

    await expect(
      withOrgTransaction(pool, orgA, async (client) => {
        await removeMemberGuarded(client, orgA, ownerA);
      }),
    ).rejects.toThrow(LastOwnerError);
  });

  it('resolves org_id through narrow SECURITY DEFINER helpers', async () => {
    expect(await lookupOrgIdForSite(pool, siteA)).toBe(orgA);
    expect(await lookupOrgIdForJourney(pool, journeyA)).toBe(orgA);
    expect(await lookupOrgIdForRun(pool, runA)).toBe(orgA);
    expect(await lookupOrgIdForFinding(pool, findingA)).toBe(orgA);
    expect(await lookupOrgIdForSite(pool, '99999999-9999-4999-8999-999999999999')).toBeNull();
  });

  it('runs development seed idempotently and refuses production', async () => {
    await seedDevelopmentData(APP_DB_URL ?? '');
    await seedDevelopmentData(APP_DB_URL ?? '');

    const prev = process.env['NODE_ENV'];
    process.env['NODE_ENV'] = 'production';
    try {
      await expect(seedDevelopmentData(APP_DB_URL ?? '')).rejects.toThrow(/production/i);
    } finally {
      process.env['NODE_ENV'] = prev;
    }
  });
});

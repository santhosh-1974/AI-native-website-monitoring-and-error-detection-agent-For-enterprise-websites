import { fileURLToPath } from 'node:url';
import { createDbPool } from './pool.js';
import { withOrgAndUserTransaction } from './tx.js';

/**
 * Idempotent development seed with synthetic data only.
 * Refuses to run in production.
 */
export async function seedDevelopmentData(databaseUrl: string): Promise<void> {
  if (process.env['NODE_ENV'] === 'production') {
    throw new Error('Refusing to run development seed when NODE_ENV=production');
  }

  const pool = createDbPool({ connectionString: databaseUrl, max: 2, applicationName: 'seed' });
  try {
    const ownerRes = await pool.query<{ id: string }>(
      `INSERT INTO users (email, password_hash, display_name, email_verified_at)
       VALUES ($1, $2, $3, now())
       ON CONFLICT (email) DO UPDATE SET display_name = EXCLUDED.display_name
       RETURNING id`,
      ['owner@demo.local', 'seed-placeholder-not-for-login', 'Demo Owner'],
    );
    const ownerId = ownerRes.rows[0]?.id;
    if (!ownerId) {
      throw new Error('Failed to upsert synthetic seed owner');
    }

    const orgId = '00000000-0000-4000-8000-000000000001';
    await withOrgAndUserTransaction(pool, orgId, ownerId, async (client) => {
      await client.query(
        `INSERT INTO organizations (id, name, slug)
         VALUES ($1, $2, $3)
         ON CONFLICT (slug) DO NOTHING`,
        [orgId, 'Demo Store Org', 'demo-store-org'],
      );
      await client.query(
        `INSERT INTO memberships (org_id, user_id, role)
         VALUES ($1, $2, 'owner')
         ON CONFLICT (org_id, user_id) DO NOTHING`,
        [orgId, ownerId],
      );
      await client.query(
        `INSERT INTO sites (org_id, name, base_url, hostname, status, verified_at, created_by)
         VALUES ($1, $2, $3, $4, 'verified', now(), $5)
         ON CONFLICT (org_id, hostname) DO NOTHING`,
        [orgId, 'Demo Shop (synthetic)', 'https://shop.demo.example', 'shop.demo.example', ownerId],
      );
      await client.query(
        `INSERT INTO sites (org_id, name, base_url, hostname, status, created_by)
         VALUES ($1, $2, $3, $4, 'pending_verification', $5)
         ON CONFLICT (org_id, hostname) DO NOTHING`,
        [
          orgId,
          'Unverified Staging (synthetic)',
          'https://staging.demo.example',
          'staging.demo.example',
          ownerId,
        ],
      );
    });
  } finally {
    await pool.end();
  }
}

async function main(): Promise<void> {
  const databaseUrl = process.env['DATABASE_URL'];
  if (!databaseUrl) {
    process.stderr.write('DATABASE_URL is required to seed development data.\n');
    process.exit(1);
  }
  await seedDevelopmentData(databaseUrl);
  process.stdout.write('Synthetic development seed complete.\n');
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main().catch((err: unknown) => {
    const message = err instanceof Error ? err.message : 'Unknown seed error';
    process.stderr.write(`Seed failed: ${message}\n`);
    process.exit(1);
  });
}

import type { DbClient, DbPool } from './pool.js';

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export class InvalidIdentifierError extends Error {
  public constructor(label: string) {
    super(`Invalid UUID identifier for ${label}`);
    this.name = 'InvalidIdentifierError';
  }
}

export function assertUuid(value: string, label: string): string {
  if (!UUID_REGEX.test(value)) {
    throw new InvalidIdentifierError(label);
  }
  return value.toLowerCase();
}

/**
 * Runs a callback inside a PostgreSQL transaction scoped to a single org_id.
 * Uses SET LOCAL via set_config(..., true) so pooled connections never retain
 * tenant context after COMMIT or ROLLBACK.
 */
export async function withOrgTransaction<T>(
  pool: DbPool,
  orgId: string,
  fn: (client: DbClient) => Promise<T>,
): Promise<T> {
  const safeOrgId = assertUuid(orgId, 'org_id');
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query("SELECT set_config('app.current_org_id', $1, true)", [safeOrgId]);
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

/**
 * Runs a callback inside a PostgreSQL transaction scoped to an authenticated user_id.
 * Used for user-owned membership/organization discovery and org creation.
 */
export async function withUserTransaction<T>(
  pool: DbPool,
  userId: string,
  fn: (client: DbClient) => Promise<T>,
): Promise<T> {
  const safeUserId = assertUuid(userId, 'user_id');
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query("SELECT set_config('app.current_user_id', $1, true)", [safeUserId]);
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

/**
 * Runs a callback inside a PostgreSQL transaction scoped to both org_id and user_id.
 */
export async function withOrgAndUserTransaction<T>(
  pool: DbPool,
  orgId: string,
  userId: string,
  fn: (client: DbClient) => Promise<T>,
): Promise<T> {
  const safeOrgId = assertUuid(orgId, 'org_id');
  const safeUserId = assertUuid(userId, 'user_id');
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query(
      "SELECT set_config('app.current_org_id', $1, true), set_config('app.current_user_id', $2, true)",
      [safeOrgId, safeUserId],
    );
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

/**
 * Runs a callback with a plain transaction without tenant settings.
 * Reserved for unauthenticated identity queries (signup/login/lookup helpers).
 */
export async function withTransaction<T>(
  pool: DbPool,
  fn: (client: DbClient) => Promise<T>,
): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

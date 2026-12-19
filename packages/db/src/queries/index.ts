import type { Role } from '@product-name/shared';
import type { DbClient, Queryable } from '../pool.js';
import { assertUuid } from '../tx.js';

export class LastOwnerError extends Error {
  public constructor() {
    super('Cannot remove or demote the last owner of an organization');
    this.name = 'LastOwnerError';
  }
}

export async function lookupOrgIdForSite(
  client: Queryable,
  siteId: string,
): Promise<string | null> {
  const id = assertUuid(siteId, 'site_id');
  const res = await client.query<{ org_id: string | null }>(
    'SELECT lookup_site_org_id($1) AS org_id',
    [id],
  );
  return res.rows[0]?.org_id ?? null;
}

export async function lookupOrgIdForJourney(
  client: Queryable,
  journeyId: string,
): Promise<string | null> {
  const id = assertUuid(journeyId, 'journey_id');
  const res = await client.query<{ org_id: string | null }>(
    'SELECT lookup_journey_org_id($1) AS org_id',
    [id],
  );
  return res.rows[0]?.org_id ?? null;
}

export async function lookupOrgIdForJourneyVersion(
  client: Queryable,
  versionId: string,
): Promise<string | null> {
  const id = assertUuid(versionId, 'journey_version_id');
  const res = await client.query<{ org_id: string | null }>(
    'SELECT lookup_journey_version_org_id($1) AS org_id',
    [id],
  );
  return res.rows[0]?.org_id ?? null;
}

export async function lookupOrgIdForRun(client: Queryable, runId: string): Promise<string | null> {
  const id = assertUuid(runId, 'run_id');
  const res = await client.query<{ org_id: string | null }>(
    'SELECT lookup_run_org_id($1) AS org_id',
    [id],
  );
  return res.rows[0]?.org_id ?? null;
}

export async function lookupOrgIdForArtifact(
  client: Queryable,
  artifactId: string,
): Promise<string | null> {
  const id = assertUuid(artifactId, 'artifact_id');
  const res = await client.query<{ org_id: string | null }>(
    'SELECT lookup_artifact_org_id($1) AS org_id',
    [id],
  );
  return res.rows[0]?.org_id ?? null;
}

export async function lookupOrgIdForFinding(
  client: Queryable,
  findingId: string,
): Promise<string | null> {
  const id = assertUuid(findingId, 'finding_id');
  const res = await client.query<{ org_id: string | null }>(
    'SELECT lookup_finding_org_id($1) AS org_id',
    [id],
  );
  return res.rows[0]?.org_id ?? null;
}

export async function lookupOrgIdForInvitationHash(
  client: Queryable,
  tokenHash: Buffer,
): Promise<string | null> {
  const res = await client.query<{ org_id: string | null }>(
    'SELECT lookup_invitation_org_id_by_hash($1) AS org_id',
    [tokenHash],
  );
  return res.rows[0]?.org_id ?? null;
}

/**
 * Updates a member's role inside an org-scoped transaction.
 * Locks all owner rows FOR UPDATE so concurrent demotions cannot remove the last owner.
 */
export async function updateMemberRoleGuarded(
  client: DbClient,
  orgId: string,
  targetUserId: string,
  nextRole: Role,
): Promise<{ org_id: string; user_id: string; role: Role } | null> {
  const safeOrgId = assertUuid(orgId, 'org_id');
  const safeUserId = assertUuid(targetUserId, 'user_id');

  const owners = await client.query<{ user_id: string }>(
    `SELECT user_id FROM memberships
     WHERE org_id = $1 AND role = 'owner'
     FOR UPDATE`,
    [safeOrgId],
  );

  const currentRes = await client.query<{ role: Role }>(
    `SELECT role FROM memberships
     WHERE org_id = $1 AND user_id = $2
     FOR UPDATE`,
    [safeOrgId, safeUserId],
  );

  const current = currentRes.rows[0];
  if (!current) {
    return null;
  }

  if (current.role === 'owner' && nextRole !== 'owner' && owners.rows.length <= 1) {
    throw new LastOwnerError();
  }

  const updated = await client.query<{ org_id: string; user_id: string; role: Role }>(
    `UPDATE memberships
     SET role = $3
     WHERE org_id = $1 AND user_id = $2
     RETURNING org_id, user_id, role`,
    [safeOrgId, safeUserId, nextRole],
  );
  return updated.rows[0] ?? null;
}

/**
 * Removes a member inside an org-scoped transaction.
 * Locks all owner rows FOR UPDATE so concurrent removals cannot leave zero owners.
 */
export async function removeMemberGuarded(
  client: DbClient,
  orgId: string,
  targetUserId: string,
): Promise<boolean> {
  const safeOrgId = assertUuid(orgId, 'org_id');
  const safeUserId = assertUuid(targetUserId, 'user_id');

  const owners = await client.query<{ user_id: string }>(
    `SELECT user_id FROM memberships
     WHERE org_id = $1 AND role = 'owner'
     FOR UPDATE`,
    [safeOrgId],
  );

  const currentRes = await client.query<{ role: Role }>(
    `SELECT role FROM memberships
     WHERE org_id = $1 AND user_id = $2
     FOR UPDATE`,
    [safeOrgId, safeUserId],
  );

  const current = currentRes.rows[0];
  if (!current) {
    return false;
  }

  if (current.role === 'owner' && owners.rows.length <= 1) {
    throw new LastOwnerError();
  }

  await client.query(`DELETE FROM memberships WHERE org_id = $1 AND user_id = $2`, [
    safeOrgId,
    safeUserId,
  ]);
  return true;
}

import { randomBytes, randomUUID } from 'node:crypto';
import { Router } from 'express';
import {
  LastOwnerError,
  lookupOrgIdForInvitationHash,
  removeMemberGuarded,
  updateMemberRoleGuarded,
  withOrgAndUserTransaction,
  withOrgTransaction,
  withUserTransaction,
  type DbClient,
  type DbPool,
} from '@product-name/db';
import { generateOpaqueToken, hashToken } from '@product-name/security';
import {
  AppError,
  acceptInvitationSchema,
  canManageTargetRole,
  createInvitationSchema,
  createOrgSchema,
  cursorPaginationSchema,
  deleteOrgSchema,
  hasMinRole,
  updateMemberRoleSchema,
  type Role,
} from '@product-name/shared';
import { writeAuditLog } from './audit.js';
import type { EmailSender } from './email.js';
import {
  assertParamUuid,
  parseBody,
  parseQuery,
  requireAuth,
  requireVerifiedUser,
  verifyCsrf,
} from './middleware.js';

const INVITE_TTL_MS = 7 * 24 * 60 * 60 * 1000;

function slugifyOrgName(name: string): string {
  const base = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
  const safeBase = base.length >= 2 ? base : 'org';
  const suffix = randomBytes(3).toString('hex');
  return `${safeBase}-${suffix}`;
}

/**
 * Resolves the caller's membership role for an organization.
 * Always returns 404 (not 403) when the caller is not a member to avoid leaking org existence.
 */
export async function resolveMembershipRole(
  client: DbClient,
  orgId: string,
  userId: string,
): Promise<Role> {
  const res = await client.query<{ role: Role; deleted_at: Date | null }>(
    `SELECT m.role, o.deleted_at
     FROM memberships m
     JOIN organizations o ON o.id = m.org_id
     WHERE m.org_id = $1 AND m.user_id = $2`,
    [orgId, userId],
  );
  const row = res.rows[0];
  if (!row || row.deleted_at !== null) {
    throw new AppError('NOT_FOUND', 'Organization not found');
  }
  return row.role;
}

export function assertMinRole(actual: Role, required: Role): void {
  if (!hasMinRole(actual, required)) {
    throw new AppError('FORBIDDEN', 'You do not have permission for this action');
  }
}

export interface OrgsRouterDeps {
  pool: DbPool;
  emailSender: EmailSender;
  dashboardOrigin: string;
}

export function createOrgsRouter(deps: OrgsRouterDeps): Router {
  const router = Router();

  router.post('/orgs', requireVerifiedUser, verifyCsrf, async (req, res, next) => {
    try {
      const userId = req.ctx.session?.user.id ?? '';
      const input = parseBody(createOrgSchema, req.body);
      const orgId = randomUUID();
      const slug = slugifyOrgName(input.name);

      await withOrgAndUserTransaction(deps.pool, orgId, userId, async (client) => {
        await client.query(`INSERT INTO organizations (id, name, slug) VALUES ($1, $2, $3)`, [
          orgId,
          input.name,
          slug,
        ]);
        await client.query(
          `INSERT INTO memberships (org_id, user_id, role) VALUES ($1, $2, 'owner')`,
          [orgId, userId],
        );
        await writeAuditLog(client, {
          orgId,
          actorUserId: userId,
          action: 'org.created',
          targetType: 'organization',
          targetId: orgId,
          metadata: { slug },
          ip: req.ip ?? null,
        });
      });

      res.status(201).json({ id: orgId, name: input.name, slug, role: 'owner' });
    } catch (err) {
      next(err);
    }
  });

  router.get('/orgs/:orgId/members', requireAuth, async (req, res, next) => {
    try {
      const orgId = assertParamUuid(req, 'orgId');
      const userId = req.ctx.session?.user.id ?? '';

      const members = await withOrgTransaction(deps.pool, orgId, async (client) => {
        const role = await resolveMembershipRole(client, orgId, userId);
        assertMinRole(role, 'admin');
        const rows = await client.query<{
          user_id: string;
          email: string;
          display_name: string;
          role: Role;
          created_at: Date;
        }>(
          `SELECT u.id AS user_id, u.email, u.display_name, m.role, m.created_at
           FROM memberships m
           JOIN users u ON u.id = m.user_id
           WHERE m.org_id = $1
           ORDER BY m.created_at ASC`,
          [orgId],
        );
        return rows.rows.map((r) => ({
          userId: r.user_id,
          email: r.email,
          displayName: r.display_name,
          role: r.role,
          createdAt: r.created_at.toISOString(),
        }));
      });

      res.status(200).json({ members });
    } catch (err) {
      next(err);
    }
  });

  router.patch('/orgs/:orgId/members/:userId', requireAuth, verifyCsrf, async (req, res, next) => {
    try {
      const orgId = assertParamUuid(req, 'orgId');
      const targetUserId = assertParamUuid(req, 'userId');
      const actorId = req.ctx.session?.user.id ?? '';
      const input = parseBody(updateMemberRoleSchema, req.body);

      const updated = await withOrgTransaction(deps.pool, orgId, async (client) => {
        const actorRole = await resolveMembershipRole(client, orgId, actorId);
        assertMinRole(actorRole, 'admin');
        if (!canManageTargetRole(actorRole, input.role)) {
          throw new AppError('FORBIDDEN', 'Admins cannot assign the owner role');
        }
        const targetRes = await client.query<{ role: Role }>(
          'SELECT role FROM memberships WHERE org_id = $1 AND user_id = $2',
          [orgId, targetUserId],
        );
        const targetRow = targetRes.rows[0];
        if (!targetRow) {
          throw new AppError('NOT_FOUND', 'Member not found');
        }
        if (!canManageTargetRole(actorRole, targetRow.role)) {
          throw new AppError('FORBIDDEN', 'Admins cannot modify owner accounts');
        }
        const result = await updateMemberRoleGuarded(client, orgId, targetUserId, input.role);
        if (!result) {
          throw new AppError('NOT_FOUND', 'Member not found');
        }
        await writeAuditLog(client, {
          orgId,
          actorUserId: actorId,
          action: 'member.role_changed',
          targetType: 'user',
          targetId: targetUserId,
          metadata: { from: targetRow.role, to: input.role },
          ip: req.ip ?? null,
        });
        return result;
      });

      res.status(200).json({ userId: updated.user_id, role: updated.role });
    } catch (err) {
      if (err instanceof LastOwnerError) {
        next(new AppError('CONFLICT', err.message));
        return;
      }
      next(err);
    }
  });

  router.delete('/orgs/:orgId/members/:userId', requireAuth, verifyCsrf, async (req, res, next) => {
    try {
      const orgId = assertParamUuid(req, 'orgId');
      const targetUserId = assertParamUuid(req, 'userId');
      const actorId = req.ctx.session?.user.id ?? '';

      await withOrgTransaction(deps.pool, orgId, async (client) => {
        const actorRole = await resolveMembershipRole(client, orgId, actorId);
        assertMinRole(actorRole, 'admin');
        const targetRes = await client.query<{ role: Role }>(
          'SELECT role FROM memberships WHERE org_id = $1 AND user_id = $2',
          [orgId, targetUserId],
        );
        const targetRow = targetRes.rows[0];
        if (!targetRow) {
          throw new AppError('NOT_FOUND', 'Member not found');
        }
        if (!canManageTargetRole(actorRole, targetRow.role)) {
          throw new AppError('FORBIDDEN', 'Admins cannot remove owner accounts');
        }
        await removeMemberGuarded(client, orgId, targetUserId);
        await writeAuditLog(client, {
          orgId,
          actorUserId: actorId,
          action: 'member.removed',
          targetType: 'user',
          targetId: targetUserId,
          ip: req.ip ?? null,
        });
      });

      res.status(204).end();
    } catch (err) {
      if (err instanceof LastOwnerError) {
        next(new AppError('CONFLICT', err.message));
        return;
      }
      next(err);
    }
  });

  router.post('/orgs/:orgId/invitations', requireAuth, verifyCsrf, async (req, res, next) => {
    try {
      const orgId = assertParamUuid(req, 'orgId');
      const actorId = req.ctx.session?.user.id ?? '';
      const input = parseBody(createInvitationSchema, req.body);
      const rawToken = generateOpaqueToken(32);
      const expiresAt = new Date(Date.now() + INVITE_TTL_MS);

      const invitation = await withOrgTransaction(deps.pool, orgId, async (client) => {
        const actorRole = await resolveMembershipRole(client, orgId, actorId);
        assertMinRole(actorRole, 'admin');
        const inserted = await client.query<{ id: string }>(
          `INSERT INTO invitations (org_id, email, role, token_hash, invited_by, expires_at)
           VALUES ($1, $2, $3, $4, $5, $6)
           RETURNING id`,
          [orgId, input.email, input.role, hashToken(rawToken), actorId, expiresAt],
        );
        const id = inserted.rows[0]?.id ?? '';
        await writeAuditLog(client, {
          orgId,
          actorUserId: actorId,
          action: 'invitation.created',
          targetType: 'invitation',
          targetId: id,
          metadata: { role: input.role },
          ip: req.ip ?? null,
        });
        return { id };
      });

      const inviteUrl = `${deps.dashboardOrigin}/invitations/${encodeURIComponent(rawToken)}`;
      await deps.emailSender.send({
        to: input.email,
        subject: 'You have been invited to PRODUCT_NAME',
        text: `Accept your invitation here (expires in 7 days): ${inviteUrl}`,
      });

      res.status(201).json({
        id: invitation.id,
        email: input.email,
        role: input.role,
        expiresAt: expiresAt.toISOString(),
      });
    } catch (err) {
      next(err);
    }
  });

  router.post('/invitations/accept', requireVerifiedUser, verifyCsrf, async (req, res, next) => {
    try {
      const userId = req.ctx.session?.user.id ?? '';
      const userEmail = req.ctx.session?.user.email.toLowerCase() ?? '';
      const input = parseBody(acceptInvitationSchema, req.body);
      const tokenHash = hashToken(input.token);

      const orgId = await lookupOrgIdForInvitationHash(deps.pool, tokenHash);
      if (!orgId) {
        throw new AppError('NOT_FOUND', 'Invitation is invalid or expired.');
      }

      const accepted = await withOrgTransaction(deps.pool, orgId, async (client) => {
        const invRes = await client.query<{
          id: string;
          email: string;
          role: Role;
          expires_at: Date;
          accepted_at: Date | null;
        }>(
          `SELECT id, email, role, expires_at, accepted_at
           FROM invitations WHERE token_hash = $1`,
          [tokenHash],
        );
        const inv = invRes.rows[0];
        if (!inv || inv.accepted_at !== null || inv.expires_at.getTime() <= Date.now()) {
          throw new AppError('NOT_FOUND', 'Invitation is invalid or expired.');
        }
        if (inv.email.toLowerCase() !== userEmail) {
          throw new AppError(
            'FORBIDDEN',
            'This invitation was issued for a different email address.',
          );
        }
        await client.query(
          `INSERT INTO memberships (org_id, user_id, role)
           VALUES ($1, $2, $3)
           ON CONFLICT (org_id, user_id) DO NOTHING`,
          [orgId, userId, inv.role],
        );
        await client.query('UPDATE invitations SET accepted_at = now() WHERE id = $1', [inv.id]);
        await writeAuditLog(client, {
          orgId,
          actorUserId: userId,
          action: 'invitation.accepted',
          targetType: 'invitation',
          targetId: inv.id,
          metadata: { role: inv.role },
          ip: req.ip ?? null,
        });
        return { orgId, role: inv.role };
      });

      res.status(200).json(accepted);
    } catch (err) {
      next(err);
    }
  });

  router.get('/orgs/:orgId/audit-logs', requireAuth, async (req, res, next) => {
    try {
      const orgId = assertParamUuid(req, 'orgId');
      const userId = req.ctx.session?.user.id ?? '';
      const query = parseQuery(cursorPaginationSchema, req.query);
      const cursorId = query.cursor && /^\d+$/.test(query.cursor) ? query.cursor : null;

      const data = await withOrgTransaction(deps.pool, orgId, async (client) => {
        const role = await resolveMembershipRole(client, orgId, userId);
        assertMinRole(role, 'admin');
        const rows = cursorId
          ? await client.query<{
              id: string;
              actor_user_id: string | null;
              action: string;
              target_type: string | null;
              target_id: string | null;
              metadata: Record<string, unknown>;
              created_at: Date;
            }>(
              `SELECT id::text, actor_user_id, action, target_type, target_id, metadata, created_at
               FROM audit_logs
               WHERE org_id = $1 AND id < $2::bigint
               ORDER BY id DESC
               LIMIT $3`,
              [orgId, cursorId, query.limit + 1],
            )
          : await client.query<{
              id: string;
              actor_user_id: string | null;
              action: string;
              target_type: string | null;
              target_id: string | null;
              metadata: Record<string, unknown>;
              created_at: Date;
            }>(
              `SELECT id::text, actor_user_id, action, target_type, target_id, metadata, created_at
               FROM audit_logs
               WHERE org_id = $1
               ORDER BY id DESC
               LIMIT $2`,
              [orgId, query.limit + 1],
            );

        const hasMore = rows.rows.length > query.limit;
        const slice = hasMore ? rows.rows.slice(0, query.limit) : rows.rows;
        const nextCursor = hasMore ? (slice[slice.length - 1]?.id ?? null) : null;
        return {
          items: slice.map((r) => ({
            id: r.id,
            actorUserId: r.actor_user_id,
            action: r.action,
            targetType: r.target_type,
            targetId: r.target_id,
            metadata: r.metadata,
            createdAt: r.created_at.toISOString(),
          })),
          nextCursor,
        };
      });

      res.status(200).json(data);
    } catch (err) {
      next(err);
    }
  });

  router.delete('/orgs/:orgId', requireAuth, verifyCsrf, async (req, res, next) => {
    try {
      const orgId = assertParamUuid(req, 'orgId');
      const userId = req.ctx.session?.user.id ?? '';
      const input = parseBody(deleteOrgSchema, req.body);

      await withOrgTransaction(deps.pool, orgId, async (client) => {
        const role = await resolveMembershipRole(client, orgId, userId);
        assertMinRole(role, 'owner');
        const orgRes = await client.query<{ name: string }>(
          'SELECT name FROM organizations WHERE id = $1 AND deleted_at IS NULL',
          [orgId],
        );
        const org = orgRes.rows[0];
        if (!org) {
          throw new AppError('NOT_FOUND', 'Organization not found');
        }
        if (org.name !== input.confirmName) {
          throw new AppError('VALIDATION_ERROR', 'Organization name confirmation does not match');
        }
        await client.query('UPDATE organizations SET deleted_at = now() WHERE id = $1', [orgId]);
        await writeAuditLog(client, {
          orgId,
          actorUserId: userId,
          action: 'org.deletion_requested',
          targetType: 'organization',
          targetId: orgId,
          ip: req.ip ?? null,
        });
      });

      res.status(200).json({ deletionRequested: true });
    } catch (err) {
      next(err);
    }
  });

  router.get('/orgs', requireAuth, async (req, res, next) => {
    try {
      const userId = req.ctx.session?.user.id ?? '';
      const items = await withUserTransaction(deps.pool, userId, async (client) => {
        const result = await client.query<{ id: string; name: string; slug: string; role: Role }>(
          `SELECT o.id, o.name, o.slug, m.role
           FROM organizations o
           JOIN memberships m ON m.org_id = o.id
           WHERE m.user_id = $1 AND o.deleted_at IS NULL
           ORDER BY o.created_at ASC`,
          [userId],
        );
        return result.rows;
      });
      res.status(200).json({ organizations: items });
    } catch (err) {
      next(err);
    }
  });

  return router;
}

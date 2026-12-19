import type { DbClient } from '@product-name/db';

export interface AuditEventInput {
  orgId: string;
  actorUserId: string | null;
  action: string;
  targetType?: string;
  targetId?: string;
  metadata?: Record<string, string | number | boolean | null>;
  ip?: string | null;
}

/**
 * Writes an append-only audit log event inside an existing org-scoped transaction.
 * Callers must never pass secrets, tokens, cookies, or credentials in metadata.
 */
export async function writeAuditLog(client: DbClient, event: AuditEventInput): Promise<void> {
  await client.query(
    `INSERT INTO audit_logs (org_id, actor_user_id, action, target_type, target_id, metadata, ip)
     VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7)`,
    [
      event.orgId,
      event.actorUserId,
      event.action,
      event.targetType ?? null,
      event.targetId ?? null,
      JSON.stringify(event.metadata ?? {}),
      event.ip ?? null,
    ],
  );
}

import type { Database } from '../../db/client.js';
import type { Prisma } from '../../generated/prisma/client.js';

/** Security-relevant actions worth a permanent record. */
export type AuditAction =
  | 'LOGIN'
  | 'LOGOUT'
  | 'SENDER_CREATED'
  | 'CAMPAIGN_SCHEDULED'
  | 'SLACK_CONNECTED'
  | 'SLACK_DISCONNECTED';

export interface AuditEntry {
  userId: string | null;
  action: AuditAction;
  entityType?: string;
  entityId?: string;
  /** Context for a reader of the log. Must never contain secrets or tokens. */
  metadata?: Prisma.InputJsonObject;
  ip?: string | null;
}

/**
 * Writes an audit entry. Pass the transaction client when the entry describes
 * a change made in that transaction, so the two are committed together or not
 * at all: there is never a login without its record, or a record of a login
 * that did not happen.
 */
export async function recordAudit(
  db: Database | Prisma.TransactionClient,
  entry: AuditEntry,
): Promise<void> {
  await db.auditLog.create({
    data: {
      userId: entry.userId,
      action: entry.action,
      entityType: entry.entityType ?? null,
      entityId: entry.entityId ?? null,
      metadata: entry.metadata ?? {},
      ip: entry.ip ?? null,
    },
  });
}

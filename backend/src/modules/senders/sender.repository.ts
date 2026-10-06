import type { Database } from '../../db/client.js';
import type { Prisma, Sender } from '../../generated/prisma/client.js';
import { recordAudit } from '../audit/audit.service.js';

/**
 * Data access for senders. Every method takes the owner's `userId` and puts it
 * in the WHERE clause, so a sender ID belonging to someone else behaves exactly
 * like an ID that does not exist.
 */
export interface SenderRepository {
  list(userId: string): Promise<Sender[]>;
  find(userId: string, id: string): Promise<Sender | null>;
  count(userId: string): Promise<number>;
  /** Inserts a sender and its audit entry together. */
  create(data: Prisma.SenderUncheckedCreateInput, audit: { ip: string | null }): Promise<Sender>;
  /** Returns the updated sender, or null if the user has no such sender. */
  update(
    userId: string,
    id: string,
    changes: Pick<
      Prisma.SenderUncheckedUpdateInput,
      'displayName' | 'hourlyLimit' | 'minDelayMs' | 'isActive'
    >,
  ): Promise<Sender | null>;
  /** Makes this sender the user's default and clears the flag on the previous one. */
  makeDefault(userId: string, id: string): Promise<Sender | null>;
}

export function createSenderRepository(db: Database): SenderRepository {
  return {
    list(userId) {
      // Default first, then oldest first, so the order is stable in the UI.
      return db.sender.findMany({
        where: { userId },
        orderBy: [{ isDefault: 'desc' }, { createdAt: 'asc' }],
      });
    },

    find(userId, id) {
      return db.sender.findFirst({ where: { id, userId } });
    },

    count(userId) {
      return db.sender.count({ where: { userId } });
    },

    create(data, audit) {
      return db.$transaction(async (tx) => {
        const sender = await tx.sender.create({ data });
        await recordAudit(tx, {
          userId: sender.userId,
          action: 'SENDER_CREATED',
          entityType: 'sender',
          entityId: sender.id,
          metadata: { email: sender.email },
          ip: audit.ip,
        });
        return sender;
      });
    },

    async update(userId, id, changes) {
      // updateMany, not update: it accepts the owner in its filter and reports
      // how many rows matched instead of throwing when none did.
      const { count } = await db.sender.updateMany({ where: { id, userId }, data: changes });
      return count === 0 ? null : db.sender.findFirst({ where: { id, userId } });
    },

    makeDefault(userId, id) {
      return db.$transaction(async (tx) => {
        const target = await tx.sender.findFirst({ where: { id, userId } });
        if (!target) return null;
        // Clear first: a partial unique index allows only one default per user,
        // so setting the new one before clearing the old one would violate it.
        await tx.sender.updateMany({
          where: { userId, isDefault: true, NOT: { id } },
          data: { isDefault: false },
        });
        return tx.sender.update({ where: { id }, data: { isDefault: true } });
      });
    },
  };
}

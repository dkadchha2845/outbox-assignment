import type { Database } from '../../db/client.js';
import type { SlackConnectionStatus } from '../../generated/prisma/client.js';
import type { SecretBox } from '../../lib/crypto.js';
import { newId } from '../../lib/ids.js';
import { recordAudit } from '../audit/audit.service.js';
import type { SlackInstallation } from './client.js';

/**
 * Data access for a user's Slack connection: at most one row per user.
 *
 * The row holds two secrets, the webhook URL and the access token. Both are
 * encrypted here, on the way in, and decrypted here, on the way out, and only
 * by `readSecrets`. Every other method returns a `SlackConnection`, which has
 * no secret in it, so a caller that only wants to show status cannot leak one.
 *
 * Each value is encrypted under a context that names its row and its field
 * (see lib/crypto.ts), so a ciphertext copied into another user's row, or
 * into the other column, does not decrypt.
 */

/** A connection as the rest of the application sees it. No secrets. */
export interface SlackConnection {
  id: string;
  userId: string;
  teamId: string;
  teamName: string;
  channelId: string;
  channelName: string;
  scope: string;
  status: SlackConnectionStatus;
  lastError: string | null;
  lastNotifiedAt: Date | null;
  createdAt: Date;
}

/** The two secrets, in the clear. Held only for the duration of one call to Slack. */
export interface SlackSecrets {
  connectionId: string;
  status: SlackConnectionStatus;
  webhookUrl: string;
  accessToken: string;
}

export interface SlackRepository {
  find(userId: string): Promise<SlackConnection | null>;
  /**
   * Stores an installation as the user's connection, replacing any they had,
   * and writes the audit entry in the same transaction.
   */
  save(
    userId: string,
    installation: SlackInstallation,
    audit: { ip: string | null },
  ): Promise<SlackConnection>;
  /** Decrypts the user's secrets. Null if they have no connection. */
  readSecrets(userId: string): Promise<SlackSecrets | null>;
  /** Deletes the user's connection. Returns whether there was one. */
  remove(userId: string, audit: { ip: string | null }): Promise<boolean>;
  /** A message was delivered: note when, and clear any earlier error. */
  markNotified(userId: string, at: Date): Promise<void>;
  /** Slack no longer accepts the webhook. The user has to connect again. */
  markRevoked(userId: string, reason: string): Promise<void>;
  /** A message could not be delivered, though the connection may be fine. */
  noteError(userId: string, reason: string): Promise<void>;
}

const publicFields = {
  id: true,
  userId: true,
  teamId: true,
  teamName: true,
  channelId: true,
  channelName: true,
  scope: true,
  status: true,
  lastError: true,
  lastNotifiedAt: true,
  createdAt: true,
} as const;

const webhookContext = (id: string): string => `slack:${id}:webhook-url`;
const tokenContext = (id: string): string => `slack:${id}:access-token`;

export function createSlackRepository(db: Database, secrets: SecretBox): SlackRepository {
  return {
    find(userId) {
      return db.slackConnection.findUnique({ where: { userId }, select: publicFields });
    },

    save(userId, installation, audit) {
      return db.$transaction(async (tx) => {
        // The row's ID is part of what its secrets are encrypted under, so it
        // has to be known first: the existing row's, or a new one.
        const existing = await tx.slackConnection.findUnique({
          where: { userId },
          select: { id: true },
        });
        const id = existing?.id ?? newId();
        const data = {
          teamId: installation.teamId,
          teamName: installation.teamName,
          channelId: installation.channelId,
          channelName: installation.channelName,
          scope: installation.scope,
          webhookUrlEncrypted: secrets.encrypt(installation.webhookUrl, webhookContext(id)),
          accessTokenEncrypted: secrets.encrypt(installation.accessToken, tokenContext(id)),
          // A fresh installation starts clean, whatever became of the last one.
          status: 'ACTIVE' as const,
          lastError: null,
          lastNotifiedAt: null,
        };
        const connection = await tx.slackConnection.upsert({
          where: { userId },
          create: { id, userId, ...data },
          // Reconnecting counts as a new connection, for "connected since".
          update: { ...data, createdAt: new Date() },
          select: publicFields,
        });
        await recordAudit(tx, {
          userId,
          action: 'SLACK_CONNECTED',
          entityType: 'slack_connection',
          entityId: connection.id,
          metadata: { teamId: installation.teamId, channelId: installation.channelId },
          ip: audit.ip,
        });
        return connection;
      });
    },

    async readSecrets(userId) {
      const row = await db.slackConnection.findUnique({
        where: { userId },
        select: { id: true, status: true, webhookUrlEncrypted: true, accessTokenEncrypted: true },
      });
      if (!row) return null;
      return {
        connectionId: row.id,
        status: row.status,
        webhookUrl: secrets.decrypt(row.webhookUrlEncrypted, webhookContext(row.id)),
        accessToken: secrets.decrypt(row.accessTokenEncrypted, tokenContext(row.id)),
      };
    },

    // These three use updateMany so that a connection deleted in the meantime
    // (the user disconnected while an alert was on its way) is not an error.
    async markNotified(userId, at) {
      await db.slackConnection.updateMany({
        where: { userId },
        data: { lastNotifiedAt: at, lastError: null },
      });
    },

    async markRevoked(userId, reason) {
      await db.slackConnection.updateMany({
        where: { userId },
        data: { status: 'REVOKED', lastError: reason },
      });
    },

    async noteError(userId, reason) {
      await db.slackConnection.updateMany({ where: { userId }, data: { lastError: reason } });
    },

    remove(userId, audit) {
      return db.$transaction(async (tx) => {
        const { count } = await tx.slackConnection.deleteMany({ where: { userId } });
        if (count === 0) return false;
        await recordAudit(tx, {
          userId,
          action: 'SLACK_DISCONNECTED',
          entityType: 'slack_connection',
          ip: audit.ip,
        });
        return true;
      });
    },
  };
}

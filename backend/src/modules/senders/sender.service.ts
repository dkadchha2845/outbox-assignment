import type { Config } from '../../config/index.js';
import { databaseErrorKind } from '../../db/errors.js';
import type { Sender } from '../../generated/prisma/client.js';
import type { SecretBox } from '../../lib/crypto.js';
import { AppError, conflict, notFound, validationError } from '../../lib/errors.js';
import { newId } from '../../lib/ids.js';
import { senderLimits, type SendingLimits } from '../rate-limit/effective-limits.js';
import { configuredMailbox } from './ethereal.provisioner.js';
import type { MailboxProvisioner, ProvisionedMailbox } from './mailbox-provisioner.js';
import type { SenderRepository } from './sender.repository.js';

/** A sender as the API returns it. SMTP credentials are never part of it. */
export interface SenderView {
  id: string;
  email: string;
  displayName: string;
  isDefault: boolean;
  isActive: boolean;
  /** What this sender is actually held to. */
  limits: SendingLimits;
  /** The system's bounds, so a form can say what values are allowed. */
  bounds: { maxHourlyLimit: number; minDelayMs: number };
}

export interface CreateSenderInput {
  displayName: string;
  hourlyLimit?: number | undefined;
  minDelayMs?: number | undefined;
}

export interface UpdateSenderInput {
  displayName?: string | undefined;
  hourlyLimit?: number | null | undefined;
  minDelayMs?: number | null | undefined;
  isDefault?: true | undefined;
  isActive?: boolean | undefined;
}

export interface SenderService {
  list(userId: string): Promise<SenderView[]>;
  create(
    userId: string,
    input: CreateSenderInput,
    context: { ip: string | null },
  ): Promise<SenderView>;
  update(userId: string, id: string, input: UpdateSenderInput): Promise<SenderView>;
  /**
   * Gives a user who has no sender a default one. Returns it, or null when the
   * user already has a sender or no mailbox source is configured. Safe to call
   * on every login.
   */
  ensureDefault(
    user: { id: string; name: string },
    context: { ip: string | null },
  ): Promise<SenderView | null>;
}

/** Enough to spread volume across mailboxes; a bound so one user cannot create them without end. */
export const MAX_SENDERS_PER_USER = 20;

/** As enforced on the API (`createSenderBody`). */
export const MAX_DISPLAY_NAME_LENGTH = 100;

/** The `context` a sender's SMTP password is encrypted under. */
export const smtpPasswordContext = (senderId: string): string => `sender:${senderId}:smtp-password`;

export function createSenderService(deps: {
  config: Config;
  senders: SenderRepository;
  secrets: SecretBox;
  /** Creates a mailbox for a new sender. Null when provisioning is switched off. */
  provisioner: MailboxProvisioner | null;
}): SenderService {
  const { config, senders, secrets } = deps;
  const system = config.sending;
  /** From ETHEREAL_USER and ETHEREAL_PASS. Backs each user's first sender when set. */
  const fromEnvironment = configuredMailbox(config.mail.ethereal);

  const obtainMailbox = async (isFirstSender: boolean): Promise<ProvisionedMailbox> => {
    if (isFirstSender && fromEnvironment) return fromEnvironment;

    if (!deps.provisioner) {
      throw new AppError(
        503,
        'NOT_CONFIGURED',
        'New senders cannot be created: mailbox provisioning is not configured.',
      );
    }
    try {
      return await deps.provisioner.provision();
    } catch (error) {
      // The provider's own words stay in the log (as the cause), not in the response.
      throw new AppError(
        502,
        'MAILBOX_PROVIDER_ERROR',
        'A mailbox could not be created right now. Please try again.',
        { cause: error },
      );
    }
  };

  const toView = (sender: Sender): SenderView => ({
    id: sender.id,
    email: sender.email,
    displayName: sender.displayName,
    isDefault: sender.isDefault,
    isActive: sender.isActive,
    limits: senderLimits(system, sender),
    bounds: { maxHourlyLimit: system.maxPerWindow, minDelayMs: system.minDelayMs },
  });

  /**
   * A sender's own limits may only tighten the system's. A value that would
   * loosen them is rejected with the bound stated, never silently clamped: the
   * user should not believe they are sending faster than they are.
   */
  const checkLimits = (input: {
    hourlyLimit?: number | null | undefined;
    minDelayMs?: number | null | undefined;
  }): void => {
    const problems = [];
    if (typeof input.hourlyLimit === 'number' && input.hourlyLimit > system.maxPerWindow) {
      problems.push({
        path: 'body.hourlyLimit',
        message: `must be at most ${system.maxPerWindow}, the system limit`,
      });
    }
    if (typeof input.minDelayMs === 'number' && input.minDelayMs < system.minDelayMs) {
      problems.push({
        path: 'body.minDelayMs',
        message: `must be at least ${system.minDelayMs}, the system minimum`,
      });
    }
    if (problems.length > 0) throw validationError(problems);
  };

  const create: SenderService['create'] = async (userId, input, context) => {
    checkLimits(input);

    const existing = await senders.count(userId);
    if (existing >= MAX_SENDERS_PER_USER) {
      throw conflict(`You can have at most ${MAX_SENDERS_PER_USER} senders.`);
    }

    const mailbox = await obtainMailbox(existing === 0);
    // The ID is chosen here, before the insert, because the password is
    // encrypted under a context that contains it.
    const id = newId();

    try {
      const sender = await senders.create(
        {
          id,
          userId,
          email: mailbox.email.trim().toLowerCase(),
          displayName: input.displayName,
          smtpHost: mailbox.smtpHost,
          smtpPort: mailbox.smtpPort,
          smtpSecure: mailbox.smtpSecure,
          smtpUser: mailbox.smtpUser,
          smtpPassEncrypted: secrets.encrypt(mailbox.smtpPass, smtpPasswordContext(id)),
          hourlyLimit: input.hourlyLimit ?? null,
          minDelayMs: input.minDelayMs ?? null,
          // A user's first sender is their default.
          isDefault: existing === 0,
        },
        context,
      );
      return toView(sender);
    } catch (error) {
      // Two "first sender" requests at once both try to be the default; the
      // partial unique index lets one through.
      if (databaseErrorKind(error) === 'unique') {
        throw conflict('A sender was created at the same time. Please try again.');
      }
      throw error;
    }
  };

  return {
    async list(userId) {
      return (await senders.list(userId)).map(toView);
    },

    create,

    async update(userId, id, input) {
      checkLimits(input);

      const current = await senders.find(userId, id);
      if (!current) throw notFound('Sender');

      const willBeActive = input.isActive ?? current.isActive;
      const willBeDefault = input.isDefault ?? current.isDefault;
      if (willBeDefault && !willBeActive) {
        throw conflict(
          current.isDefault
            ? 'The default sender cannot be deactivated. Make another sender the default first.'
            : 'An inactive sender cannot be the default.',
        );
      }

      const changes = {
        ...(input.displayName !== undefined ? { displayName: input.displayName } : {}),
        ...(input.hourlyLimit !== undefined ? { hourlyLimit: input.hourlyLimit } : {}),
        ...(input.minDelayMs !== undefined ? { minDelayMs: input.minDelayMs } : {}),
        ...(input.isActive !== undefined ? { isActive: input.isActive } : {}),
      };

      let updated =
        Object.keys(changes).length > 0 ? await senders.update(userId, id, changes) : current;
      if (updated && input.isDefault && !current.isDefault) {
        updated = await senders.makeDefault(userId, id);
      }
      if (!updated) throw notFound('Sender');

      return toView(updated);
    },

    async ensureDefault(user, context) {
      if ((await senders.count(user.id)) > 0) return null;
      if (!fromEnvironment && !deps.provisioner) return null;

      try {
        return await create(
          user.id,
          { displayName: user.name.trim().slice(0, MAX_DISPLAY_NAME_LENGTH) || 'Me' },
          context,
        );
      } catch (error) {
        // Two logins at once: the other one created the sender.
        if (error instanceof AppError && error.status === 409) return null;
        throw error;
      }
    },
  };
}

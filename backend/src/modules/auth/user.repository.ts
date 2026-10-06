import type { Database } from '../../db/client.js';
import { databaseErrorKind } from '../../db/errors.js';
import type { User } from '../../generated/prisma/client.js';
import { recordAudit } from '../audit/audit.service.js';
import type { GoogleProfile } from './google-identity.js';

/** The signed-in user as the rest of the application sees them. */
export interface AuthUser {
  id: string;
  email: string;
  name: string;
  avatarUrl: string | null;
}

/**
 * How a login related to existing data.
 *   returning: this Google account has logged in before.
 *   linked:    first login with this Google account, attached to a user that
 *              already existed with the same verified email (seeded data).
 *   created:   a new user.
 */
export type LoginOutcome = 'returning' | 'linked' | 'created';

/**
 * A user with this email exists and already belongs to a different Google
 * account. Email addresses get reassigned (a company recycles an address), so
 * a matching email alone is not proof of being the same person.
 */
export class AccountConflictError extends Error {
  constructor() {
    super('account_conflict');
    this.name = 'AccountConflictError';
  }
}

export interface UserRepository {
  findById(id: string): Promise<AuthUser | null>;
  /** The user with this email, created if absent. Used by the test-only login. */
  findOrCreateByEmail(email: string, name: string): Promise<AuthUser>;
  /** Records a successful Google login and returns the user it belongs to. */
  recordGoogleLogin(
    profile: GoogleProfile,
    context: { ip: string | null },
  ): Promise<{ user: AuthUser; outcome: LoginOutcome }>;
}

const toAuthUser = (user: User): AuthUser => ({
  id: user.id,
  email: user.email,
  name: user.name,
  avatarUrl: user.avatarUrl,
});

export function createUserRepository(db: Database): UserRepository {
  const recordOnce: UserRepository['recordGoogleLogin'] = (profile, context) =>
    db.$transaction(async (tx) => {
      const now = new Date();
      const shown = { name: profile.name, avatarUrl: profile.avatarUrl, lastLoginAt: now };

      // The Google account ID is the identity. The email is only an attribute:
      // it can change, and the stored one is left as it was.
      const account = await tx.oAuthAccount.findUnique({
        where: {
          provider_providerAccountId: { provider: 'GOOGLE', providerAccountId: profile.subject },
        },
      });

      let user: User;
      let outcome: LoginOutcome;

      if (account) {
        user = await tx.user.update({ where: { id: account.userId }, data: shown });
        outcome = 'returning';
      } else {
        const sameEmail = await tx.user.findUnique({
          where: { email: profile.email },
          include: { oauthAccounts: { where: { provider: 'GOOGLE' } } },
        });
        const googleAccounts = sameEmail?.oauthAccounts ?? [];

        // The two reads above are separate statements, so another login for the
        // same account may have committed between them. If the account that
        // was missing a moment ago is there now, this is simply a repeat login.
        const committedMeanwhile = googleAccounts.some(
          (linked) => linked.providerAccountId === profile.subject,
        );

        if (sameEmail && committedMeanwhile) {
          user = await tx.user.update({ where: { id: sameEmail.id }, data: shown });
          outcome = 'returning';
        } else if (sameEmail && googleAccounts.length > 0) {
          throw new AccountConflictError();
        } else {
          if (sameEmail) {
            user = await tx.user.update({ where: { id: sameEmail.id }, data: shown });
            outcome = 'linked';
          } else {
            user = await tx.user.create({ data: { email: profile.email, ...shown } });
            outcome = 'created';
          }
          await tx.oAuthAccount.create({
            data: { userId: user.id, provider: 'GOOGLE', providerAccountId: profile.subject },
          });
        }
      }

      await recordAudit(tx, {
        userId: user.id,
        action: 'LOGIN',
        entityType: 'user',
        entityId: user.id,
        metadata: { provider: 'google', outcome },
        ip: context.ip,
      });

      return { user: toAuthUser(user), outcome };
    });

  return {
    async findById(id) {
      const user = await db.user.findUnique({ where: { id } });
      return user ? toAuthUser(user) : null;
    },

    async findOrCreateByEmail(email, name) {
      const user = await db.user.upsert({
        where: { email },
        update: { lastLoginAt: new Date() },
        create: { email, name },
      });
      return toAuthUser(user);
    },

    async recordGoogleLogin(profile, context) {
      try {
        return await recordOnce(profile, context);
      } catch (error) {
        // Two first logins for the same account at the same moment (a double
        // click, two tabs) both find nothing and both insert; the unique
        // constraints let one through and roll the other back. The rows now
        // exist, so running again finds them and takes the "returning" path.
        if (databaseErrorKind(error) !== 'unique') throw error;
        return recordOnce(profile, context);
      }
    },
  };
}

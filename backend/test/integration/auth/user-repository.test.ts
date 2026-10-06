import { describe, expect, it } from 'vitest';
import { seedDatabase } from '../../../prisma/seed.js';
import type { GoogleProfile } from '../../../src/modules/auth/google-identity.js';
import {
  AccountConflictError,
  createUserRepository,
} from '../../../src/modules/auth/user.repository.js';
import { useTestDatabase } from '../../helpers/db.js';
import { createUser } from '../../helpers/factories.js';

const ada: GoogleProfile = {
  subject: 'google-sub-ada',
  email: 'ada@example.com',
  name: 'Ada Lovelace',
  avatarUrl: 'https://lh3.googleusercontent.com/a/ada',
};
const context = { ip: '203.0.113.7' };

describe('recording a Google login', () => {
  const db = useTestDatabase();
  const users = createUserRepository(db);

  const counts = async () => ({
    users: await db.user.count(),
    accounts: await db.oAuthAccount.count(),
    audits: await db.auditLog.count(),
  });

  describe('a first login', () => {
    it('creates the user, the Google account link, and an audit entry', async () => {
      const { user, outcome } = await users.recordGoogleLogin(ada, context);

      expect(outcome).toBe('created');
      expect(user).toEqual({
        id: expect.any(String) as string,
        email: 'ada@example.com',
        name: 'Ada Lovelace',
        avatarUrl: 'https://lh3.googleusercontent.com/a/ada',
      });
      expect(await counts()).toEqual({ users: 1, accounts: 1, audits: 1 });

      const account = await db.oAuthAccount.findFirstOrThrow();
      expect(account).toMatchObject({
        userId: user.id,
        provider: 'GOOGLE',
        providerAccountId: 'google-sub-ada',
      });

      const audit = await db.auditLog.findFirstOrThrow();
      expect(audit).toMatchObject({
        userId: user.id,
        action: 'LOGIN',
        entityType: 'user',
        entityId: user.id,
        ip: '203.0.113.7',
        metadata: { provider: 'google', outcome: 'created' },
      });
    });

    it('stores nothing from Google beyond identity: no tokens anywhere', async () => {
      await users.recordGoogleLogin(ada, context);

      const everything = JSON.stringify([
        await db.user.findMany(),
        await db.oAuthAccount.findMany(),
        await db.auditLog.findMany(),
      ]);
      expect(everything).not.toMatch(/token|ya29\.|eyJ/i);
    });
  });

  describe('a repeat login', () => {
    it('finds the same user and creates no new user or account', async () => {
      const first = await users.recordGoogleLogin(ada, context);

      const second = await users.recordGoogleLogin(ada, context);

      expect(second.outcome).toBe('returning');
      expect(second.user.id).toBe(first.user.id);
      expect(await counts()).toEqual({ users: 1, accounts: 1, audits: 2 });
    });

    it('refreshes the name, the avatar, and the last login time', async () => {
      const first = await users.recordGoogleLogin(ada, context);
      const before = await db.user.findUniqueOrThrow({ where: { id: first.user.id } });

      const { user } = await users.recordGoogleLogin(
        { ...ada, name: 'Ada King', avatarUrl: null },
        context,
      );

      expect(user).toMatchObject({ name: 'Ada King', avatarUrl: null });
      const after = await db.user.findUniqueOrThrow({ where: { id: first.user.id } });
      expect(after.lastLoginAt.getTime()).toBeGreaterThanOrEqual(before.lastLoginAt.getTime());
      expect(after.createdAt).toEqual(before.createdAt);
    });

    it('recognizes the account by its Google ID even after its email changed', async () => {
      const first = await users.recordGoogleLogin(ada, context);

      const second = await users.recordGoogleLogin(
        { ...ada, email: 'ada.king@example.com' },
        context,
      );

      expect(second.outcome).toBe('returning');
      expect(second.user.id).toBe(first.user.id);
      expect(await db.user.count()).toBe(1);
    });
  });

  describe('linking by verified email', () => {
    it('attaches a first Google login to a user that exists without one (seeded data)', async () => {
      const seeded = await seedDatabase(db, { userEmail: ada.email });

      const { user, outcome } = await users.recordGoogleLogin(ada, context);

      expect(outcome).toBe('linked');
      expect(user.id).toBe(seeded.userId);
      expect(user.name).toBe('Ada Lovelace');
      expect(await db.user.count()).toBe(1);
      expect(await db.email.count({ where: { userId: user.id } })).toBe(11);
    });

    it('refuses when that user already belongs to a different Google account', async () => {
      await users.recordGoogleLogin(ada, context);
      const before = await counts();

      const attempt = users.recordGoogleLogin(
        { ...ada, subject: 'google-sub-someone-else' },
        context,
      );

      await expect(attempt).rejects.toBeInstanceOf(AccountConflictError);
      // Nothing was written: no second account, no audit entry for a login that did not happen.
      expect(await counts()).toEqual(before);
    });
  });

  describe('two different people', () => {
    it('get two separate users', async () => {
      const first = await users.recordGoogleLogin(ada, context);
      const second = await users.recordGoogleLogin(
        { subject: 'google-sub-grace', email: 'grace@example.com', name: 'Grace', avatarUrl: null },
        context,
      );

      expect(second.user.id).not.toBe(first.user.id);
      expect(await counts()).toEqual({ users: 2, accounts: 2, audits: 2 });
    });
  });

  describe('concurrent first logins for one account', () => {
    it('all succeed and leave exactly one user and one account', async () => {
      const results = await Promise.all(
        Array.from({ length: 8 }, () => users.recordGoogleLogin(ada, context)),
      );

      expect(new Set(results.map((result) => result.user.id)).size).toBe(1);
      expect(results.filter((result) => result.outcome === 'created')).toHaveLength(1);
      expect(await db.user.count()).toBe(1);
      expect(await db.oAuthAccount.count()).toBe(1);
      // One audit entry per login that completed; none for the attempts that were rolled back.
      expect(await db.auditLog.count()).toBe(8);
    });
  });

  describe('findById', () => {
    it('returns the user without internal fields', async () => {
      const created = await createUser(db, { email: 'someone@example.com', name: 'Someone' });

      expect(await users.findById(created.id)).toEqual({
        id: created.id,
        email: 'someone@example.com',
        name: 'Someone',
        avatarUrl: null,
      });
    });

    it('returns null for an unknown ID', async () => {
      expect(await users.findById('0192a1b2-c3d4-7e5f-8a6b-0c1d2e3f4a5b')).toBeNull();
    });
  });
});

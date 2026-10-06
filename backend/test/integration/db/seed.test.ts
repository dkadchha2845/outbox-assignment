import { describe, expect, it } from 'vitest';
import { seedDatabase } from '../../../prisma/seed.js';
import { useTestDatabase } from '../../helpers/db.js';
import { createEmail } from '../../helpers/factories.js';

describe('development seed', () => {
  const db = useTestDatabase();
  const options = { userEmail: 'Demo.User@Example.com' };

  it('creates a user, two senders, and emails in every state the dashboard shows', async () => {
    const summary = await seedDatabase(db, options);

    expect(summary).toMatchObject({ senders: 2, campaigns: 2, emailsCreated: 11 });

    const user = await db.user.findUniqueOrThrow({ where: { email: 'demo.user@example.com' } });
    expect(user.id).toBe(summary.userId);

    const byStatus = await db.email.groupBy({ by: ['status'], _count: true });
    expect(Object.fromEntries(byStatus.map((row) => [row.status, row._count]))).toEqual({
      SCHEDULED: 6,
      SENT: 4,
      FAILED: 1,
    });
  });

  it('gives the user exactly one default sender', async () => {
    await seedDatabase(db, options);

    expect(await db.sender.count({ where: { isDefault: true } })).toBe(1);
  });

  it('plans scheduled emails in sequence order, spaced by the campaign delay', async () => {
    await seedDatabase(db, options);

    const scheduled = await db.email.findMany({
      where: { status: 'SCHEDULED' },
      orderBy: { sequence: 'asc' },
      include: { campaign: true },
    });
    const gaps = scheduled
      .slice(1)
      .map((email, i) => email.scheduledAt.getTime() - (scheduled[i]?.scheduledAt.getTime() ?? 0));

    expect(gaps).toEqual(Array(scheduled.length - 1).fill(scheduled[0]?.campaign.delayMs));
    expect(scheduled.every((email) => email.scheduledAt > new Date())).toBe(true);
  });

  it('creates nothing the second time it runs', async () => {
    await seedDatabase(db, options);
    const before = await Promise.all([
      db.user.count(),
      db.sender.count(),
      db.emailCampaign.count(),
      db.email.count(),
    ]);

    const second = await seedDatabase(db, options);

    expect(second.emailsCreated).toBe(0);
    expect(
      await Promise.all([
        db.user.count(),
        db.sender.count(),
        db.emailCampaign.count(),
        db.email.count(),
      ]),
    ).toEqual(before);
  });

  it('does not touch data that belongs to other users', async () => {
    const other = await createEmail(db, { recipient: 'john.smith@example.com' });

    await seedDatabase(db, options);

    expect(await db.email.findUniqueOrThrow({ where: { id: other.id } })).toEqual(other);
    expect(await db.user.count()).toBe(2);
  });
});

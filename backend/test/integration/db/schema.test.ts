import { afterAll, describe, expect, it } from 'vitest';
import { createDatabase } from '../../../src/db/client.js';
import { testDatabaseUrl } from '../../helpers/env.js';

describe('migrated schema', () => {
  const db = createDatabase({ url: testDatabaseUrl() });

  afterAll(async () => {
    await db.$disconnect();
  });

  it('creates every table', async () => {
    const rows = await db.$queryRaw<{ tablename: string }[]>`
      SELECT tablename FROM pg_tables
      WHERE schemaname = 'public' AND tablename <> '_prisma_migrations'
      ORDER BY tablename`;

    expect(rows.map((row) => row.tablename)).toEqual([
      'audit_logs',
      'email_campaigns',
      'emails',
      'oauth_accounts',
      'rate_limit_events',
      'senders',
      'slack_connections',
      'users',
    ]);
  });

  it('defines the email statuses in lifecycle order', async () => {
    const rows = await db.$queryRaw<{ label: string }[]>`
      SELECT e.enumlabel AS label
      FROM pg_enum e JOIN pg_type t ON t.oid = e.enumtypid
      WHERE t.typname = 'email_status'
      ORDER BY e.enumsortorder`;

    expect(rows.map((row) => row.label)).toEqual([
      'SCHEDULED',
      'PROCESSING',
      'SENT',
      'FAILED',
      'CANCELLED',
    ]);
  });

  it('stores every timestamp column as timestamptz', async () => {
    const rows = await db.$queryRaw<{ table_name: string; column_name: string }[]>`
      SELECT table_name, column_name
      FROM information_schema.columns
      WHERE table_schema = 'public'
        AND table_name <> '_prisma_migrations'
        AND data_type = 'timestamp without time zone'`;

    expect(rows).toEqual([]);
  });

  it('refuses to delete a sender that still has campaigns, but lets a user delete cascade', async () => {
    const rules = await db.$queryRaw<{ name: string; rule: string }[]>`
      SELECT constraint_name AS name, delete_rule AS rule
      FROM information_schema.referential_constraints
      WHERE constraint_schema = 'public'
      ORDER BY constraint_name`;
    const ruleOf = Object.fromEntries(rules.map((row) => [row.name, row.rule]));

    expect(ruleOf).toMatchObject({
      email_campaigns_sender_id_fkey: 'NO ACTION',
      emails_sender_id_fkey: 'NO ACTION',
      email_campaigns_user_id_fkey: 'CASCADE',
      emails_user_id_fkey: 'CASCADE',
      emails_campaign_id_fkey: 'CASCADE',
      audit_logs_user_id_fkey: 'SET NULL',
    });
  });
});

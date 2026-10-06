import { describe, expect, it } from 'vitest';
import { useTestDatabase } from '../../helpers/db.js';
import { createEmail } from '../../helpers/factories.js';

describe('database indexes', () => {
  const db = useTestDatabase();

  it('has exactly the indexes the design lists, and no others', async () => {
    const rows = await db.$queryRaw<{ indexname: string }[]>`
      SELECT indexname FROM pg_indexes
      WHERE schemaname = 'public' AND tablename <> '_prisma_migrations'
      ORDER BY indexname`;

    expect(rows.map((row) => row.indexname)).toEqual([
      'audit_logs_pkey',
      'audit_logs_user_id_created_at_idx',
      'email_campaigns_pkey',
      'email_campaigns_sender_id_idx',
      'email_campaigns_user_id_created_at_idx',
      'email_campaigns_user_id_idempotency_key_key',
      'emails_bull_job_id_key',
      'emails_campaign_id_recipient_key',
      'emails_campaign_id_sequence_key',
      'emails_pending_enqueue_idx',
      'emails_pkey',
      'emails_recipient_idx',
      'emails_sender_id_status_scheduled_at_idx',
      'emails_sent_view_idx',
      'emails_user_id_status_scheduled_at_idx',
      'oauth_accounts_pkey',
      'oauth_accounts_provider_provider_account_id_key',
      'oauth_accounts_user_id_idx',
      'rate_limit_events_pkey',
      'rate_limit_events_sender_id_window_start_key',
      'rate_limit_events_user_id_idx',
      'senders_one_default_per_user_key',
      'senders_pkey',
      'senders_user_id_email_key',
      'slack_connections_pkey',
      'slack_connections_user_id_key',
      'users_email_key',
      'users_pkey',
    ]);
  });

  it('keeps the partial indexes partial', async () => {
    const rows = await db.$queryRaw<{ name: string; predicate: string }[]>`
      SELECT c.relname AS name, pg_get_expr(i.indpred, i.indrelid) AS predicate
      FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid
      WHERE i.indpred IS NOT NULL
      ORDER BY c.relname`;

    expect(rows).toEqual([
      {
        name: 'emails_pending_enqueue_idx',
        predicate: "((status = 'SCHEDULED'::email_status) AND (enqueued_at IS NULL))",
      },
      {
        name: 'emails_sent_view_idx',
        predicate: "((status = 'SENT'::email_status) OR (status = 'FAILED'::email_status))",
      },
      { name: 'senders_one_default_per_user_key', predicate: 'is_default' },
    ]);
  });

  /**
   * A partial index is only useful if the planner can prove that a query's
   * WHERE clause implies the index predicate. The application filters with
   * `status IN (...)`; the index is declared with `OR`. This checks that
   * PostgreSQL treats the two as equivalent. Sequential scans are disabled so
   * the result does not depend on how few rows the test table holds.
   */
  it('lets the Sent view query use its partial index', async () => {
    const email = await createEmail(db);

    const plan = await db.$transaction(async (tx) => {
      // Fresh statistics, so the plan does not depend on what earlier tests left behind.
      await tx.$executeRawUnsafe('ANALYZE emails');
      await tx.$executeRawUnsafe('SET LOCAL enable_seqscan = off');
      await tx.$executeRawUnsafe('SET LOCAL enable_bitmapscan = off');
      return tx.$queryRawUnsafe<{ 'QUERY PLAN': string }[]>(
        `EXPLAIN SELECT id FROM emails
         WHERE user_id = '${email.userId}' AND status IN ('SENT', 'FAILED')
         ORDER BY finalized_at DESC LIMIT 25`,
      );
    });

    expect(plan.map((row) => row['QUERY PLAN']).join('\n')).toContain('emails_sent_view_idx');
  });

  it('lets the startup repair query use its partial index', async () => {
    await createEmail(db);

    const plan = await db.$transaction(async (tx) => {
      // Fresh statistics, so the plan does not depend on what earlier tests left behind.
      await tx.$executeRawUnsafe('ANALYZE emails');
      await tx.$executeRawUnsafe('SET LOCAL enable_seqscan = off');
      await tx.$executeRawUnsafe('SET LOCAL enable_bitmapscan = off');
      return tx.$queryRawUnsafe<{ 'QUERY PLAN': string }[]>(
        `EXPLAIN SELECT id FROM emails
         WHERE status = 'SCHEDULED' AND enqueued_at IS NULL
         ORDER BY id LIMIT 500`,
      );
    });

    expect(plan.map((row) => row['QUERY PLAN']).join('\n')).toContain('emails_pending_enqueue_idx');
  });
});

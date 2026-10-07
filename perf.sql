DO $$
DECLARE
  v_user_id UUID;
  v_sender_id UUID;
  v_campaign_id UUID;
BEGIN
  SELECT id INTO v_user_id FROM "users" ORDER BY id LIMIT 1;
  SELECT id INTO v_sender_id FROM "senders" WHERE "user_id" = v_user_id LIMIT 1;
  SELECT id INTO v_campaign_id FROM "email_campaigns" WHERE "user_id" = v_user_id LIMIT 1;

  INSERT INTO "emails" (
    id, "campaign_id", "sender_id", "user_id", recipient, status, "scheduled_at", "created_at", "updated_at", "version", sequence, bull_job_id
  )
  SELECT
    gen_random_uuid(),
    v_campaign_id,
    v_sender_id,
    v_user_id,
    'perf' || i || '@example.com',
    CASE WHEN i % 2 = 0 THEN 'SCHEDULED'::email_status ELSE 'SENT'::email_status END,
    now(),
    now(),
    now(),
    1,
    i,
    'job-' || i
  FROM generate_series(1, 100000) AS i;
END $$;

EXPLAIN ANALYZE SELECT COUNT(*) FROM "emails" WHERE "user_id" = (SELECT id FROM "users" ORDER BY id LIMIT 1);
EXPLAIN ANALYZE SELECT COUNT(*) FROM "emails" WHERE "user_id" = (SELECT id FROM "users" ORDER BY id LIMIT 1) AND "status" = 'SCHEDULED';
EXPLAIN ANALYZE SELECT COUNT(*) FROM "emails" WHERE "user_id" = (SELECT id FROM "users" ORDER BY id LIMIT 1) AND "status" = 'SENT';
EXPLAIN ANALYZE SELECT * FROM "emails" WHERE "user_id" = (SELECT id FROM "users" ORDER BY id LIMIT 1) AND "status" = 'SCHEDULED' ORDER BY "scheduled_at" ASC LIMIT 50;
EXPLAIN ANALYZE SELECT * FROM "emails" WHERE "user_id" = (SELECT id FROM "users" ORDER BY id LIMIT 1) ORDER BY "created_at" DESC LIMIT 50;

# QA Checklist

Status: nothing verified yet · 2026-10-06

A box is ticked only with evidence: the command that was run and its output, or a note of what was done by hand and when. "Automated" means a test in the repository. "Live" means exercised by hand against the real external service.

## 1. Critical acceptance tests

| ID | Scenario | Expected | Type | Evidence |
| --- | --- | --- | --- | --- |
| AT-1 | Schedule an email for a future time | Row is `SCHEDULED`; delayed job `email-{id}` exists with the right delay | Automated | **Passes** (2026-10-06): `backend/test/acceptance/at-01-schedule-future-email.test.ts`. Each row is `SCHEDULED` with `enqueued_at` set; each job is `delayed`, carries only IDs, and is due within 50 ms of the planned time. |
| AT-2 | Worker sends the email | Job completes; SMTP send occurs; row is `SENT` with `sentAt` and `messageId` | Automated, plus one Ethereal send | |
| AT-3 | Kill API and worker, restart before the scheduled time | Email sends once at the scheduled time | Automated with child processes | |
| AT-4 | Submit the same request twice with one `Idempotency-Key`; add the same job twice | One campaign, one job per email, one send per email | Automated | |
| AT-5 | Limit 2 per window, 5 emails | 2 in the first window, 2 in the second, 1 in the third; none lost | Automated, short windows | |
| AT-6 | Three worker processes, many emails | No email sent twice; no window above the limit | Automated with child processes | |
| AT-7 | Gap of 2 seconds | Every pair of consecutive sends for a sender is at least 2 s apart | Automated | |
| AT-8a | Slack connected, limit reached | Exactly one alert request for the window | Automated against a stub | |
| AT-8b | Slack connected, limit reached | A real message appears in the channel | Live | |
| AT-8c | Slack disconnected, limit reached | No Slack call; emails continue; no errors | Automated | |
| AT-9 | Search by recipient, by subject, by status | Matching emails returned; another user's emails never returned | Automated | |
| AT-10 | Open `/admin/queues` | `401` without credentials; live counts with them | Automated and by hand | |

## 2. Submission checklist

### Authentication
- [x] Google OAuth login works (live) — 2026-10-06, see the live verification log
- [x] Logout works — live 2026-10-06, plus 11 automated tests
- [ ] Name, email, and avatar displayed
- [x] Unauthenticated API calls return `401` — automated sweep of every documented endpoint
- [ ] A user cannot read another user's emails, senders, or Slack status

### Compose and scheduling
- [ ] Compose works end to end
- [ ] CSV upload works; text file upload works
- [ ] Valid, invalid, and duplicate counts are correct
- [ ] Backend rejects invalid recipients sent directly to the API
- [ ] Confirmation summary shows count, start, delay, and hourly limit
- [ ] Multiple senders supported and selectable

### Queue and persistence
- [x] Rows persist in PostgreSQL — one transaction per campaign; atomicity tested across insert batches
- [x] BullMQ delayed jobs created with deterministic IDs — AT-1 and `job-ids.test.ts`
- [ ] Redis persistence (AOF) on; jobs survive a Redis restart
- [x] Worker processes jobs — in-process and as a real separate process (stream transport; SMTP in Phase 7)
- [ ] Ethereal send works (live), preview link opens
- [ ] Restart persistence tested
- [ ] Idempotency tested

### Throughput
- [x] Concurrency configurable through `WORKER_CONCURRENCY` — read from the environment; peak-concurrency test in Task 9.1
- [ ] Minimum delay configurable and enforced
- [ ] Hourly limit configurable and enforced
- [ ] Limiting holds across multiple worker processes
- [ ] Rate-limited emails are rescheduled, not dropped
- [ ] 1,000-email scenario run and results recorded

### Slack
- [ ] Slack OAuth works (live)
- [ ] Rate-limit alert arrives in Slack (live)
- [ ] One alert per sender per window
- [ ] Disconnect works; alerts stop; sending continues
- [ ] Reconnect works without a restart

### Search
- [ ] Emails indexed on schedule and on status change
- [ ] Search works by recipient, subject, and status
- [ ] With Elasticsearch stopped, scheduling and sending still work

### Dashboard
- [ ] Bull Board reachable and protected
- [ ] Scheduled view correct
- [ ] Sent view correct
- [ ] Loading states
- [ ] Empty states
- [ ] Error states
- [ ] Layout matches the Figma frame by frame

### Engineering
- [ ] Security review completed
- [ ] Performance review completed
- [ ] README complete
- [ ] `.env.example` complete and free of real values
- [ ] `docker compose up` brings up healthy PostgreSQL, Redis, and Elasticsearch
- [ ] All tests pass
- [ ] Lint and type check pass
- [ ] No secrets in the repository or its history
- [ ] No cron, no polling scheduler
- [ ] Original work
- [ ] Commit history is clean and descriptive
- [ ] Repository is private and shared with `Mitrajit` and `Yadav036`
- [ ] Demo video recorded, five minutes or less

## 3. Live verification log

| Date | What | Result | Notes |
| --- | --- | --- | --- |
| 2026-10-06 | Google OAuth round trip | **Passed** | Real Google account, real consent screen ("Sign in to continue to REACHINBOX"). `LOGIN_SUCCEEDED` logged with outcome `created`; `GET /api/auth/me` returned the name, email, and avatar; PostgreSQL has the user, the Google account link, and a `LOGIN` audit entry, and no token anywhere; Redis has one session holding only `userId`, with the pre-login session gone (rotated). |
| 2026-10-06 | Logout, called from the dashboard's origin | **Passed** | From a page on `http://localhost:5173`: `/me` 200, `POST /api/auth/logout` 204, `/me` 401, logout again 204. Session removed from Redis; `LOGOUT` audited. This also exercised CORS with credentials across origins. |
| 2026-10-06 | Write from a non-dashboard origin | **Refused, as designed** | The same logout call from a page on `http://localhost:4000` (the API's own origin) returned 403 `ORIGIN_NOT_ALLOWED` and left the session intact. |
| | Ethereal send and preview | | |
| | Slack OAuth connect | | |
| | Slack test message | | |
| | Slack rate-limit alert | | |
| | Slack disconnect and reconnect | | |

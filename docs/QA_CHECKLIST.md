# QA Checklist

Status: in progress · 2026-10-07

A box is ticked only with evidence: the command that was run and its output, or a note of what was done by hand and when. "Automated" means a test in the repository. "Live" means exercised by hand against the real external service.

## 1. Critical acceptance tests

| ID | Scenario | Expected | Type | Evidence |
| --- | --- | --- | --- | --- |
| AT-1 | Schedule an email for a future time | Row is `SCHEDULED`; delayed job `email-{id}` exists with the right delay | Automated | **Passes** (2026-10-06): `backend/test/acceptance/at-01-schedule-future-email.test.ts`. Each row is `SCHEDULED` with `enqueued_at` set; each job is `delayed`, carries only IDs, and is due within 50 ms of the planned time. |
| AT-2 | Worker sends the email | Job completes; SMTP send occurs; row is `SENT` with `sentAt` and `messageId` | Automated, plus one Ethereal send | **Passes** (2026-10-06). Automated: `backend/test/acceptance/at-02-worker-sends-email.test.ts` schedules through the API and a real worker sends over a real SMTP conversation to a local server; the job completes, the server holds the message with our Message-ID and both parts, and the row is `SENT`. Live: `at-02-ethereal.live.test.ts` does the same against Ethereal, in-process and with the API and worker as separate processes, and reads the message back from Ethereal's inbox. See the live log. |
| AT-3 | Kill API and worker, restart before the scheduled time | Email sends once at the scheduled time | Automated with child processes | **Passes** (2026-10-07): `backend/test/acceptance/at-03-restart-persistence.test.ts`. `src/server.ts` and `src/worker.ts` run as separate processes, configured as in production, and are stopped with `SIGKILL`. After the kill the delayed job in Redis and the row in PostgreSQL are unchanged; after the restart the same job (same creation time, same due time) is still the only one, the API logs no repair, and the email is sent once within 1.5 s of its scheduled time, counted at a local TLS mail server. Variants: the due time passes while everything is down (sent once on restart, by the worker alone); three kill-and-restart rounds; a 20-email campaign. |
| AT-4 | Submit the same request twice with one `Idempotency-Key`; add the same job twice | One campaign, one job per email, one send per email | Automated | **Passes** (2026-10-07): `backend/test/acceptance/at-04-idempotency.test.ts`. One campaign of six emails is attacked at every layer: the request sent seven times (five at once), every job re-added three ways, two extra jobs per email under other IDs, three workers, and two attempts turned away by the mail server so retries happen. Result: one campaign, six rows, six jobs unchanged, and the local SMTP server holds exactly one message per recipient. Removing the API's key check, the deterministic job ID, or the worker's claim each makes it fail. |
| AT-5 | Limit 2 per window, 5 emails | 2 in the first window, 2 in the second, 1 in the third; none lost | Automated, short windows | **Passes** (2026-10-07): `backend/test/acceptance/at-05-hourly-limit-rollover.test.ts`. Five emails scheduled through the API with an hourly limit of 2 and two-second windows are released 2, 2, 1 in three consecutive windows, in schedule order, and the local mail server holds each once. While waiting, the three moved emails are `SCHEDULED` with `deferredUntil` set and their jobs in the delayed set, and the API's scheduled list says so. Also with three workers, and with a real worker process killed while three were waiting: its replacement sends them in their windows. |
| AT-6 | Three worker processes, many emails | No email sent twice; no window above the limit | Automated with child processes | **Passes** (2026-10-07): `backend/test/acceptance/at-06-07-rate-limit-across-workers.test.ts`. Three `src/worker.ts` processes, fifteen slots, 58 emails from three senders all due at once, two-second windows. Each email is released and sent exactly once; no sender's window is above its limit (8 and 5); both limited senders filled windows. Giving each process its own counters, as an in-memory limiter would have, makes the test fail. |
| AT-7 | Gap of 2 seconds | Every pair of consecutive sends for a sender is at least 2 s apart | Automated | **Passes** (2026-10-07): same test. A sender with a 2,000 ms delay sends six emails through three processes; the smallest time between consecutive releases, on Redis's clock, is asserted `>= 2000` with no tolerance, and first to last is at least ten seconds. `limiter-gap.test.ts` asserts the same from racing connections. |
| AT-8a | Slack connected, limit reached | Exactly one alert request for the window | Automated against a stub | **Passes** (2026-10-07): `backend/test/acceptance/at-08-slack-alert.test.ts`. Three emails with a limit of 2, scheduled through the API and sent by a real worker with the real limiter: the stand-in for Slack receives exactly one request, on the webhook of the channel that user connected, with the documented text (sender, limit, window, `Emails deferred: 1`) and three blocks; the event is recorded `SENT`. Five emails give one alert in each of the two windows that fill. `slack-alert-deduplication.test.ts` repeats it with three `src/worker.ts` processes: two full windows, two requests, and each of the three de-duplication layers holds with the other two removed. This proves what is sent, not that Slack accepts it; AT-8b does that. |
| AT-8b | Slack connected, limit reached | A real message appears in the channel | Live | **Accepted by Slack** (2026-10-07, 10:12:25 UTC). Three emails with an hourly limit of 2, scheduled over HTTP and sent by the real worker through Ethereal. The second send reached the limit for the 10:00–11:00 UTC window; 370 ms later the worker logged `SLACK_ALERT_SENT` (`deferredCount: 1`), meaning Slack's webhook for the connected channel answered `200`. Event row: `SENT`. See the live log. Not checked by this tool: the sight of the message in the channel itself. |
| AT-8c | Slack disconnected, limit reached | No Slack call; emails continue; no errors | Automated | **Passes** (2026-10-07): same file. With no connection, the stand-in receives nothing, all three emails are sent once, the event is recorded `SKIPPED_NOT_CONNECTED`, the skip is logged at `info`, and no line is logged at `error`. Also: a user who disconnects between two windows gets no second alert; with Slack answering `503` throughout, every email is sent once in its window and the alert is recorded `FAILED` after three tries; an alert that cannot even be queued does not stop its email. |
| AT-9 | Search by recipient, by subject, by status | Matching emails returned; another user's emails never returned | Automated | **Passes** (2026-10-07): `backend/test/acceptance/at-09-search.test.ts`, 42 tests through the real API against the real Elasticsearch. An address is found whole, by a part, by its domain, and by the first letters of a part; a subject and a body by their words; `acme invoice` by a recipient and a subject together. Status, date range, and sender filter alone and combined. With two users holding the same matching emails, each sees only their own, in results and in totals, and eleven attempts to reach the other's (an extra `userId` parameter, their sender's ID, `userId:` and `OR` and `*` in the text) return nothing of theirs. Removing the user filter from the query builder fails three tests. |
| AT-10 | Open `/admin/queues` | `401` without credentials; live counts with them | Automated and by hand | **Passes** (2026-10-07): `backend/test/acceptance/at-10-bull-board.test.ts`, 41 tests. Without credentials, with eight kinds of wrong ones, and with four malformed headers: `401` and the `WWW-Authenticate` challenge, on the page and on every path under it; a signed-in session does not open it. With them: the page, and all three queues with counts that change as jobs are added. Twenty wrong tries from one address, then `429`; forty right ones, all `200`. Writes from another origin `403`; in production every write `405`. With no credentials configured, `404` in development and in production alike. By hand: see the live log. |

## 2. Submission checklist

### Authentication
- [x] Google OAuth login works (live) — 2026-10-06, see the live verification log
- [x] Logout works — live 2026-10-06, plus 11 automated tests
- [x] Name, email, and avatar displayed — in the sidebar's user card; live 2026-10-07 with a real Google account (name, address, and Google's picture), plus tests for a missing or broken picture and for long values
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
- [x] Redis persistence (AOF) on; jobs survive a Redis restart — by hand, 2026-10-07, see the live verification log
- [x] Worker processes jobs — in-process and as a real separate process, with the stream transport and with SMTP
- [x] Ethereal send works (live), preview link opens — 2026-10-06, see the live verification log
- [x] Restart persistence tested — AT-3, real processes killed with `SIGKILL`
- [x] Worker crash mid-send tested — `worker-crash.test.ts`: a real worker killed with `SIGKILL` the moment the mail server has the message; the email ends `FAILED`/`AMBIGUOUS_SMTP_OUTCOME` and the server sees one conversation, ever
- [x] Graceful stop leaves nothing in `PROCESSING` — `SIGTERM` during a send: the send completes and is recorded before the process exits 0
- [x] Ambiguous SMTP outcome is never resent — `ambiguous-smtp-outcome.test.ts`: one SMTP transaction, `FAILED`/`AMBIGUOUS_SMTP_OUTCOME`, including when the server had in fact kept the message
- [x] Idempotency tested — AT-4, plus per-layer tests (`schedule.test.ts`, `job-ids.test.ts`, `claim.test.ts`)

### Throughput
- [x] Concurrency configurable through `WORKER_CONCURRENCY` — `concurrency.test.ts`: the peak number of simultaneous sends equals the setting, in-process (1, 2, 5) and for the real worker process (1, 3)
- [x] Minimum delay configurable and enforced — AT-7; `limiter-gap.test.ts`; the strictest of the system, sender, and campaign values applies
- [x] Hourly limit configurable and enforced — `limiter.test.ts` (30 emails over five racing connections: 7, 7, 7, 7, 2) and AT-6
- [x] Limiting holds across multiple worker processes — AT-6 and AT-7 with three real worker processes
- [x] Rate-limited emails are rescheduled, not dropped — AT-5: moved emails stay `SCHEDULED` with `deferredUntil`, and all are sent
- [ ] 1,000-email scenario run and results recorded

### Slack
- [x] Slack OAuth works (live) — 2026-10-07, real workspace connected over a tunnel; see the live log
- [x] Rate-limit alert arrives in Slack (live) — 2026-10-07, accepted by Slack's webhook with `200` (AT-8b)
- [x] One alert per sender per window — three worker processes, two windows, two requests (`slack-alert-deduplication.test.ts`); each layer tested alone
- [x] Disconnect works; alerts stop; sending continues — automated against the stand-in (AT-8); not exercised against the real Slack
- [x] Reconnect works without a restart — automated against the stand-in: a user who connects between two windows gets the alert for the second, with the workers left running; not exercised against the real Slack

### Search
- [x] Emails indexed on schedule and on status change — `search-indexing.test.ts`: 1,000 emails scheduled over HTTP are 1,000 documents from one job; sent, failed, and deferred emails reach the index through both real workers
- [x] Search works by recipient, subject, and status — AT-9
- [x] With Elasticsearch stopped, scheduling and sending still work — `search-outage.test.ts` in every run (network cut), and `npm run test:outage -w backend` with the container really stopped and started (2026-10-07, passed in 17 s; the container was up 13 seconds afterwards). In both: five emails scheduled and sent on the first try, lists working, search `503`, `/ready` `200` with `elasticsearch: down`; then six waiting index jobs complete and search returns all five as sent

### Dashboard
- [x] Bull Board reachable and protected — AT-10, and viewed in a browser with live jobs on 2026-10-07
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
| 2026-10-06 | Ethereal mailbox provisioning | **Passed** | `npm run test:live -w backend`: real accounts created at Ethereal; `smtp.ethereal.email:587` accepted a login with the returned credentials over STARTTLS and refused a wrong password (`EAUTH`). `npm run db:seed -w backend` gave both seeded senders mailboxes; the passwords, read back from the database and decrypted, were accepted by Ethereal. |
| 2026-10-06 | Ethereal send and preview (AT-2) | **Passed** | `npm run test:live -w backend`, 5 tests. The API process (`src/server.ts`) and the worker process (`src/worker.ts`, `MAIL_TRANSPORT=smtp`) ran as separate processes. An email scheduled over HTTP to `grace.hopper@example.com` was sent by the worker; Ethereal answered `250 Accepted [STATUS=new MSGID=asUwRz.La…]`; the row became `SENT` with message ID `<01a11244-9933-75e6-ba6d-9379e784423f@ethereal.email>`. Preview: https://ethereal.email/message/asUwRz.LazyYOI3easUwTFz99noLdObXAAAAAZeW46IXzHloHXPswLliTNI — opened in a browser: subject, `From: Live Check <qa7lx54qmxmffwsg@ethereal.email>`, the recipient, our Message-ID, and both an HTML and a plain-text view. Ethereal keeps messages for a limited time, so this link will stop working; rerun the command for a fresh one. Note: Ethereal preview links are public to anyone who has the URL, so the API returns `previewUrl` only to the email's owner. |
| 2026-10-06 | SMTP failure at Ethereal | **Passed** | `npm run test:live -w backend`: a send with a wrong password was refused by `smtp.ethereal.email` with a `535` at login, classified as permanent, with nothing sent. This is the one failure the real service can be asked for; the others (4xx, 5xx at each command, drops, silence) are produced by a local SMTP server in `smtp-failures.test.ts`. |
| 2026-10-07 | Redis restart with a delayed job in it | **Passed** | `appendonly yes`, `appendfsync everysec`. Added a job delayed by one hour (`email-0192a1b2-…`, created 1791357921055, due 1791361521055), waited two seconds, ran `docker compose restart redis` (uptime afterwards: 5 s), and read the job back: state `delayed`, same creation time, same due time, delayed set size 1. A first attempt at this check was invalid (the script failed before adding the job) and was redone. |
| 2026-10-07 | *How the Slack checks were made* | | The dashboard does not exist yet, and the API refuses a browser write from any other origin (D-25). A 40-line stand-in for the dashboard's dev server ran on `localhost:5173`, serving one page and proxying `/api` and `/auth` to the API, as Vite will; the calls below were made with `fetch` from that page, with the session from a real Google login. "Accepted by Slack" means Slack's own endpoint answered `200` to a post on a webhook that Slack issued in the OAuth flow. |
| 2026-10-07 | Slack OAuth connect | **Passed** | Real Slack app, real workspace. `SLACK_REDIRECT_URI` was a `trycloudflare.com` tunnel to port 4000. From a signed-in browser session, `GET /api/slack/connect` redirected to Slack; the owner chose a channel and approved on Slack's screen; Slack redirected to the tunnel's `/api/slack/callback`, which answered with a redirect to the dashboard's address with `?slack=connected`. `SLACK_CONNECTED` logged at 10:08:50 UTC with the workspace name and nothing secret. PostgreSQL: one `slack_connections` row, `ACTIVE`, scope `incoming-webhook`, the channel as chosen; the webhook address and the token stored as `v1:` ciphertext with neither `hooks.slack` nor `xox` readable in them; a `SLACK_CONNECTED` audit entry. Redis: no state key left (it was consumed). `GET /api/slack/status` returned `connected: true`, `status: active`, the workspace and channel. Before the flow, the callback called through the tunnel with no state was refused with `invalid_state`. |
| 2026-10-07 | Slack test message | **Accepted by Slack** | `POST /api/slack/test` from a page on the dashboard's origin, with the session cookie: `200 { sent: true }`, which the API returns only when Slack's webhook answers `200`. `lastNotifiedAt` on the connection went from `null` to 10:12:04 UTC, `lastError` stayed `null`. |
| 2026-10-07 | Slack rate-limit alert (AT-8b) | **Accepted by Slack** | `POST /api/emails/schedule`: three recipients, `hourlyLimit: 2`, `delaySeconds: 2`, default sender (an Ethereal mailbox). The worker process (`MAIL_TRANSPORT=smtp`, real one-hour windows) logged: 10:12:22.975 first send released (1 of 2); 10:12:24.965 second released (2 of 2) and `SENDER_LIMIT_REACHED`; 10:12:25.335 `SLACK_ALERT_SENT`, job `rl-alert-<sender>-1791367200000`, `deferredCount: 1`; 10:12:26.943 the third email `EMAIL_RESCHEDULED` to 11:00:00; 10:12:26 and 10:12:28 `EMAIL_SENT` for the first two, one attempt each. The alert was accepted while both emails were still in their SMTP conversations: neither waited for the other. `rate_limit_events`: window 10:00–11:00, limit 2, deferred 1, `SENT`. The third email is `SCHEDULED` with `deferredUntil` 11:00:00 and its job is in the delayed set. |
| 2026-10-07 | Queue dashboard with live jobs | **Passed** | The API (`npm run dev -w backend`) with `BULL_BOARD_USER` and `BULL_BOARD_PASSWORD` set. `GET /admin/queues` without credentials: `401` with the `Basic` challenge. With them, in a browser: the page loads under the application's normal security headers with no console errors, and lists `email-send` (9 jobs: 7 delayed, 2 completed), `notifications` (1 completed, the morning's Slack alert), and `search-index` (0), each marked "No workers". The worker was then started: the labels cleared, the overdue deferred email from the AT-8b check was sent through Ethereal (`wasDeferred: true`), and the board went to 6 delayed and 5 completed, with one job on `search-index`. The completed job's detail shows its five identifiers and its result, nothing else. `GET /ready` gave the same numbers. The credentials were supplied to the browser by a local relay that adds the header, so they were not typed or put in a URL. |
| 2026-10-07 | Search on real data | **Passed, without the HTTP layer** | `npm run search:reindex -w backend` on the development database: 14 emails read, 14 documents written to `emails-v1-20261007t125645676z`, alias moved, `emails-v1` removed. The search service, called directly for the owner of the AT-8b emails: `at8b` finds the three, all `sent`, including the one sent minutes before by the worker; `hourly lim` with `status=sent` finds them with `hourly` and `limit` highlighted; the same search for another user finds none. Not done: the same through `GET /api/search/emails` with a browser session, which needs a Google sign-in. That path is covered by AT-9 against the test index. |
| 2026-10-07 | Login from the dashboard's login page | **Passed** | `http://localhost:5173/login`, served by Vite with `/api` and `/auth` proxied to the API. "Login with Google" led to Google's page ("Sign in to continue to REACHINBOX") with the callback `http://localhost:4000/auth/google/callback`, PKCE, state, and nonce in the request. The account owner signed in there. The browser came back to `http://localhost:5173/scheduled` with `GET /api/auth/me` answering `200`. |
| 2026-10-07 | The shell with a real account | **Passed** | The sidebar showed the account's name and address and the picture Google supplies, "Scheduled 0" and "Sent 3" (the three emails of the AT-8b check), with the entry for the current address highlighted. Positions measured in the browser equal the Figma's (see `DESIGN.md`). |
| 2026-10-07 | Sign out from the account menu | **Passed** | Chevron on the user card, then "Sign out": `POST /api/auth/logout` answered `204`, the next `GET /api/auth/me` answered `401`, and the application was on `/login`. Going Back landed on `/login` again and showed nothing of the account. |
| | Slack disconnect and reconnect | Not done | Covered against the stand-in only (revoke called, row deleted, alerts stop; reconnect replaces the channel). Doing it live revokes the installation and needs the owner to approve again. |

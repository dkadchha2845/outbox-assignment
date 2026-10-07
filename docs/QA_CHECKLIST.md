# QA Checklist

Status: in progress · 2026-10-08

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
- [x] Compose works end to end — live 2026-10-07 on a test-mode backend (session from `POST /auth/test-login`, not Google): typed recipients, subject, and message; Send; summary; one `201`; toast; Scheduled; then Sent with Ethereal preview links. Plus 43 automated tests of the flow
- [x] CSV upload works; text file upload works — live 2026-10-07, both through the real parse endpoint, see the log
- [x] Valid, invalid, and duplicate counts are correct — live 2026-10-07: a file with 250 addresses, 8 bad values, and 12 repeats showed 250, 8, and 12
- [ ] Backend rejects invalid recipients sent directly to the API
- [x] Confirmation summary shows count, start, delay, and hourly limit — and the sender and subject; it opens before anything is sent to the server
- [x] Multiple senders supported and selectable — the From menu lists the senders that can send; "Add sender" made a second Ethereal mailbox live (`201`) and chose it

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
- [x] Scheduled view correct — live 2026-10-07 with 60 emails over three server pages, and two that the hourly limit had moved shown at their new time
- [x] Sent view correct — live 2026-10-07: sent emails newest first, two failed ones with the worker's reason, and the status filter
- [x] Loading states — skeleton rows at the real rows' positions, measured with list requests held back four seconds
- [x] Empty states — live as a user with no emails
- [x] Error states — live with the API stopped: the loaded list kept its rows and said they might be stale, the other showed the error with Retry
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
| 2026-10-07 | *How the dashboard and Compose checks were made* | | From a worktree, while another checkout's servers held ports 4000 and 5173. A second API and worker were started from this worktree with `NODE_ENV=test` on a database, a Redis database, and a search index of their own, behind a second Vite server on port 5174 that the API was told is the dashboard's origin. The session came from `POST /auth/test-login`, which exists only in test mode; **Google sign-in was not part of these checks** (it was verified from the login page on 2026-10-07, below). Mail went through real Ethereal mailboxes that the API created. Everything else was the real code: the same API, BullMQ worker, PostgreSQL, Redis, and Elasticsearch. |
| 2026-10-07 | Scheduled view against the API | **Passed** | 60 emails scheduled through the API for the next day: listed soonest first, "1–25 of 60", pages 2 and 3 fetched with `page=2&pageSize=25` (`200`), `?page=9` corrected to `?page=3`. Five more for now with an hourly limit of 3: the worker sent three and moved two, shown at 8:30:00 PM for a 7:56:33 PM plan as "Rescheduled"; sidebar "Scheduled 62", "Sent 3". At 8:30 the worker sent the two. |
| 2026-10-07 | Sent view, a failed email, and the filter | **Passed** | Two emails scheduled from a second sender that was then deactivated: the worker failed them, and the view showed "Failed" with "The sender was deactivated before this email was sent." on hover. Filter "All 5, Sent 3, Failed 2"; Failed requested `status=failed`. |
| 2026-10-07 | Email detail | **Passed** | Opened from the lists: a sent email with its body (a list and a link), "Sent" and the time, the delivery facts, and a link to `https://ethereal.email/message/…`; a failed one with the reason and the back arrow to `/sent?status=failed`. An unknown ID (`404`) and a malformed one (`422`) both showed "This email does not exist". |
| 2026-10-07 | The API stopped under the dashboard | **Passed** | The Scheduled list, already loaded, kept its 25 rows and said "Could not refresh this list. It may be out of date."; the Sent list, not yet loaded, showed "Could not load sent and failed emails" with Retry, the sidebar still there. With the API started again the list loaded on its next interval (`502`, then `200`) before Retry was pressed; Retry itself is covered by tests only. |
| 2026-10-07 | Upload and the summary | **Passed** | A CSV with a header, 250 addresses, 8 bad values, 12 repeats in other capitals: `200`, "250 valid, 8 invalid, 12 duplicates", the bad rows at lines 252 to 259 with reasons. A `.txt` with three addresses, one already there: two added. A 1.4 MB file and a `.pdf`: refused in the browser, no request. A UTF-16 file named `.csv`: `422`, the server's message shown. The browser tool cannot work a file chooser, so each file was built in the page from real content and given to the same input a chooser fills. |
| 2026-10-07 | Compose end to end | **Passed** | Typed in the real page: three recipients and one invalid entry (kept in the field with its message, then deleted), a subject, a message. Send opened "Schedule 3 emails?" with the sender, "Now", "2 seconds between emails", "200 emails an hour". A real double click on Schedule made one `POST /api/emails/schedule` (`201`); the counts went from 60 to 63 scheduled. Toast "3 emails scheduled"; the Scheduled view opened with the three at the top, the first already "Sending"; ten seconds later all three were in Sent, each with an Ethereal preview link. This check found one fault, which was fixed: text put into the To field without key presses was not split into addresses. |
| 2026-10-07 | The shell with a real account | **Passed** | The sidebar showed the account's name and address and the picture Google supplies, "Scheduled 0" and "Sent 3" (the three emails of the AT-8b check), with the entry for the current address highlighted. Positions measured in the browser equal the Figma's (see `DESIGN.md`). |
| 2026-10-07 | Sign out from the account menu | **Passed** | Chevron on the user card, then "Sign out": `POST /api/auth/logout` answered `204`, the next `GET /api/auth/me` answered `401`, and the application was on `/login`. Going Back landed on `/login` again and showed nothing of the account. |
| 2026-10-08 | *How the Slack UI checks were made* | | As on 2026-10-07 for the dashboard: a second API (`NODE_ENV=test`, port 4100) and Vite (5174) from a worktree, on a database, Redis DB, and index of their own, with a test-login session, not Google. `SLACK_API_BASE_URL` pointed at a local stand-in for Slack (not in the repository) that answers `oauth.v2.access`, webhooks, and `auth.revoke` as `backend/test/helpers/slack-stub.ts` does and also serves a consent page with Allow and Cancel. Everything between the browser and the stand-in was the real application. "Accepted" below means accepted by the stand-in. |
| 2026-10-08 | "Connect" reaches Slack | **Passed, as far as Slack's sign-in** | With the real Slack app's client ID in place of the stand-in, "Connect" in the sidebar led through `GET /api/slack/connect` to `slack.com`, which took the request and showed "Sign in to your workspace". The consent screen is behind that sign-in and was not seen. |
| 2026-10-08 | Slack from the dashboard: connect and cancel | **Passed against the stand-in** | Cancel: back on `/scheduled`, no parameter in the address, "Slack was not connected: the request was declined on Slack's screen." beside "Connect". Allow: back on `/scheduled`, the toast "Slack connected. Rate-limit alerts go to #alerts in Outbox Labs.", the section "Connected". |
| 2026-10-08 | Slack from the dashboard: test message | **Passed against the stand-in** | One press, one webhook post with the test text; the section showed "Test message sent to #alerts." and the server's time. With the stand-in answering `503`: the API's sentence and "The last message was not delivered (http_503)." With it answering as a removed webhook: the section turned to "Reconnect". |
| 2026-10-08 | Slack from the dashboard: reconnect and disconnect | **Passed against the stand-in** | "Reconnect" replaced the revoked connection. "Disconnect", Escape: dialog closed, focus back on the button, still connected. "Disconnect", confirm: one `auth.revoke` at the stand-in, no row left in `slack_connections`, the section back to "Connect" with the focus on it. |
| 2026-10-08 | axe in a real browser | **One rule reported, as expected** | axe-core 4.14.0 run on the whole document in the built-in browser, in the same test-mode stack, on Scheduled (43 rows), Sent, a search with results, an email, and Compose. The only rule reported on any of them was `color-contrast` (serious), on: initials on the green avatar (2.2:1), the labels of "Compose", "Send" and "Upload List" (3.2:1), and "CORE" and "INTEGRATIONS" (2.1:1). Those are the Figma's colors (DESIGN.md, section 3). Two more were reported and fixed: the count on the active sidebar entry (4.4:1, now 6.5:1) and the "DELIVERY" label (2.1:1, now 4.9:1). The login page was not run in the browser; the tests cover its structure, and its colors are the same tokens. |
| 2026-10-08 | Keyboard walkthrough | **Passed** | Real key presses in the built-in browser. Scheduled: Tab goes logo, account menu, Compose, Scheduled, Sent, "Connect Slack", then the top bar and rows; the sixth stop showed the 2 px `primary` ring. Compose: Back, Send later, Send, From, To, Upload List, Subject, the two number boxes, the ten toolbar buttons, Message, and round to Back again; every stop had a name and matched `:focus-visible`, and the editor did not hold Tab. Dialog: "Disconnect" opened by keyboard, Escape closed it with the focus back on the button; confirming moved the focus to "Connect". |
| 2026-10-08 | AT-3 from the compiled output | **Passed, five runs in a row** | `backend/test/acceptance/at-03-compiled.test.ts`: `npm run build` from an empty `dist/`, then `node dist/server.js` and `node dist/worker.js` (no loader). Schedule, SIGKILL both, start both, the email is sent once within 1.5 s of its time; and three emails at a limit of two per window go 2 then 1, which needs the compiled worker to read `acquire.lua` from `dist/`. With the copy step taken out of the build script, all four tests fail. Run with the four source-level AT-3 tests: 8 tests, five consecutive passes, 46 to 48 s each. |
| 2026-10-08 | Redis restarted under a running API and worker | **Passed, three runs** | `backend/test/acceptance/redis-restart.docker.test.ts` (`npm run test:outage -w backend`), on a `redis:7.4-alpine` container the test starts with `--appendonly yes --appendfsync everysec`, as the Compose service has; the Compose Redis was not touched. Three emails waiting as delayed jobs. `docker restart`: three delayed jobs before and after, the same two processes (one `API_STARTED`, one `WORKER_STARTED` each) reconnected, every email sent once and not early, the login session still valid, and a new schedule request accepted. `docker kill` 2.5 s after scheduling, then `start`: the same. `docker stop` across the scheduled time: nothing sent while it was down, all three sent once after. Not tested: a kill inside the one-second fsync window, where the last second of writes can be lost by design; the startup repair (`enqueuePending`) is what restores jobs then, and has tests of its own. |
| | Slack disconnect and reconnect | Not done | Covered against the stand-in only (revoke called, row deleted, alerts stop; reconnect replaces the channel). Doing it live revokes the installation and needs the owner to approve again. |

## 4. Test suites and coverage

| Suite | Command | Needs | What it is |
| --- | --- | --- | --- |
| Backend, unit | `npm run test:unit -w backend` | Nothing | Pure logic: parsing, validation, planning, limits, SMTP classification, encryption, query building, shutdown ordering. |
| Backend, integration | `npm run test:integration -w backend` | The Compose services | The real application on the test database, Redis database 1, and the `emails-test` alias; real worker processes where a test says so. Includes `test/acceptance`. |
| Backend, acceptance only | `npm run test:acceptance -w backend` | The Compose services | AT-1 to AT-10 of section 1 and their companions. |
| Backend, live | `npm run test:live -w backend` | The network | The tests that talk to Ethereal itself. Skipped by a plain `npm test`. |
| Backend, outage | `npm run test:outage -w backend` | Docker control | The Elasticsearch outage with the container really stopped (a plain `npm test` runs the same scenario with the network cut), and Redis restarted under a running API and worker, on a Redis container the test starts for itself. Skipped by a plain `npm test`. |
| Frontend | `npm test -w frontend` | Nothing | Screens through the real routes, guards, and API client over a replaced `fetch`; axe; contrast; keyboard. |

### Backend coverage (Task 20.1, 2026-10-08)

Measured with V8 over every file under `backend/src` (D-62). `npm run test:coverage -w backend`.

| Run | Tests | Statements | Branches | Functions | Lines |
| --- | --- | --- | --- | --- | --- |
| Unit only, before Task 20.1 | 558 | 25.4% | 31.7% | 22.1% | 25.0% |
| Unit only, after | 668 | 28.9% | 35.0% | 27.3% | 28.3% |
| Whole suite, before Task 20.1 | 1,494 | 90.0% | 88.4% | 88.2% | 90.5% |

The modules Task 20.1 names, in the unit tests alone unless noted:

| Module | File | Lines | Branches | What is not covered |
| --- | --- | --- | --- | --- |
| Address validation | `recipients/validator.ts` | 100% | 95.5% | One `?? ''` on a capture group that always exists. |
| Parser | `recipients/parser.ts` | 100% | 95.7% | Two `??` fallbacks the compiler asks for on an index that is always present. The refusal of an unreadable CSV was the one uncovered line, and has three tests now. |
| Planner | `campaigns/planner.ts` | 100% | 100% | |
| Limit resolver | `rate-limit/effective-limits.ts` | 100% | 100% | |
| Error classifier | `mail/classify-error.ts`, `mail/smtp-failure.ts` | 100% | 96%, 100% | A fallback sentence for a code that the table beside it always has. |
| Crypto | `lib/crypto.ts` | 100% | 100% | |
| Status transitions | `emails/email.repository.ts` | 100% | 85.7% | Each is one conditional `UPDATE`, so they are tested against PostgreSQL (`test/integration/emails/transitions.test.ts`, 26 tests), not as units: a unit test of SQL would test a stand-in. |
| Query builder | `search/query.ts` | 100% | 100% | |

What the report found that nothing covered, and what was done:

| Found | Done |
| --- | --- |
| `lib/shutdown.ts`, 0%: it only ever ran in child processes, which V8 does not instrument. | 10 unit tests: steps in order, each awaited; a failing step reported, the rest still run, exit 1; a second signal ignored; the time limit exits 1 and does not fire after a clean finish; `closeHttpServer`; the log events. |
| `lib/timeout.ts`, `lib/secure-compare.ts`, `lib/ids.ts`, `queues/names.ts`, `db/errors.ts`, `search/document.ts`, `lib/errors.ts`, `mail/smtp-failure.ts`: reached only through integration tests, never stated on their own. | Unit tests for each (110 new in all, with the ten above): the job ID formats and that they contain no colon; the database error kinds by code and never by message; that a document never carries a null or a highlight mark; `Retry-After` never under one second. |
| Still at 0% in the report: `server.ts`, `worker.ts`. | Nothing: they are the entry points, run for real by every process-level test (restart, crash, three workers), and are wiring. |

### Frontend coverage (Task 20.8, 2026-10-08)

Measured with V8 over every source file under `frontend/src`, tests and test helpers excluded. `npm run test:coverage -w frontend`.

| Run | Tests | Statements | Branches | Functions | Lines |
| --- | --- | --- | --- | --- | --- |
| Before Task 20.8 | 743 | 94.9% | 93.8% | 93.2% | 96.2% |
| After | 780 | 98.2% | 95.0% | 98.0% | 99.3% |

Every page that shows data, in each state (`src/pages/states.test.tsx`, one test for each cell; each state also has fuller tests beside the component that draws it):

| Page | Loading | Empty | Error | Populated |
| --- | --- | --- | --- | --- |
| Scheduled | "Loading scheduled emails…" | "Nothing scheduled" | "Could not load scheduled emails", Retry | the table and its rows |
| Sent | "Loading sent and failed emails…" | "Nothing sent yet" | "Could not load sent and failed emails", Retry | the table and its rows |
| An email | "Loading the email…" | "This email does not exist" (404) | "Could not load this email", Retry | the subject as the title |
| Compose | "Loading the form…" | "Choose a sender", with "Add sender" | "Could not load your senders", Retry | the form, from the default sender |

Forms: Compose's rules are in `compose-schema.test.ts` (each field's bounds, against the sender's limits) and shown per field in `ComposePage.test.tsx`, `RecipientsField.test.tsx`, `SendLaterPopover.test.tsx`, and `ComposeSubmit.test.tsx`; the filter's range in `FilterPopover.test.tsx`. Login has no form: it is a link.

What the report found, and what was done:

| Found | Done |
| --- | --- |
| `pages/PlaceholderPage.tsx`, 0%: used by nothing since Phase 15. | Removed. |
| `pages/tokens/*`, 0%: the token sheet, a development page that a production build leaves out, so it breaks unseen. | Three tests: it opens without a session and names every token; its specimen rows draw; axe finds nothing. |
| `pages/RouteErrorPage.tsx`: its 404 branch and its Reload button untested, and `role="alert"` on the `main` element, which the axe scenarios did not reach. | The alert moved inside the landmark; tests for both branches, the button, and axe. |
| `services/search.ts`: two branches for inputs it is never given, and a value that is not a day passed on as it was. | One function, `instantOn`, tested: a day becomes its first or last millisecond in the reader's zone, and anything else is not sent. |
| `services/schedule.ts`: the key made without `crypto.randomUUID` (a page served over plain http) never run. | Tested: 32 hexadecimal characters, accepted by the server's rule, never repeated. |
| `components/ui/Toast.tsx`: no tests of its own. | Four: the second line, no empty second line, several at once, and the error outside its provider. |
| Still uncovered: `main.tsx` (three lines that mount the application), and single branches in seven files, each a fallback for a value that TypeScript says may be absent and never is. | Nothing. |


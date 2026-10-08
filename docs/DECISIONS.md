# Decision Log

Each entry: the options, the choice, the reason, and what it costs. New decisions are appended as tasks surface them. Status is `Proposed` until the planning phase is approved.

---

## D-01 PostgreSQL with Prisma

- **Options:** PostgreSQL or MySQL; Prisma, Drizzle, Knex, or raw SQL.
- **Chosen:** PostgreSQL 16 with Prisma.
- **Reason:** Partial indexes and CHECK constraints (both used here), `timestamptz`, and typed queries with committed migrations.
- **Trade-off:** Prisma cannot express partial indexes or CHECK constraints in its schema, so those live as raw SQL in migrations. Conditional status updates use `updateMany` and its row count.

## D-02 npm workspaces monorepo

- **Options:** npm workspaces, pnpm workspaces, two separate repositories.
- **Chosen:** One repository, npm workspaces, `backend/` and `frontend/`.
- **Reason:** npm is already installed; a reviewer needs one clone and one install.
- **Trade-off:** No shared package for types. The API contract is duplicated as TypeScript types in the frontend and kept honest by `API_SPEC.md` and end-to-end tests. Recipient parsing is server-only, which removes the one piece of logic that would otherwise need sharing.

## D-03 The API and the worker are separate processes

- **Options:** One process running Express and the BullMQ worker; two processes.
- **Chosen:** Two entry points, `server.ts` and `worker.ts`.
- **Reason:** They scale and fail independently, and the restart and multi-worker acceptance tests need to kill and start them separately.
- **Trade-off:** Two commands to run locally. A root script starts both.

## D-04 Job payloads carry IDs only

- **Options:** Put subject, body, and recipient in the job; put only identifiers.
- **Chosen:** Identifiers only. The worker reads the row at send time.
- **Reason:** One source of truth, no personal data or large bodies in Redis, nothing sensitive on Bull Board.
- **Trade-off:** One indexed read per job.

## D-05 Database write first, then enqueue

- **Options:** Enqueue then commit; commit then enqueue; an outbox table drained by a poller.
- **Chosen:** Commit, then `addBulk`, then mark `enqueuedAt`. Repair by idempotent client retry and a one-shot startup query.
- **Reason:** The only possible inconsistency is a row without a job, which is detectable and safe to repair because job IDs are deterministic. An outbox poller would be the textbook answer but is a polling loop, which the brief's constraints are best read as excluding.
- **Trade-off:** If the API crashes mid-request and neither the client retries nor the API restarts, those rows wait. Both repairs are tested.

## D-06 At-most-once when the SMTP outcome is unknown

- **Options:** Retry (at-least-once); do not retry (at-most-once).
- **Chosen:** Do not retry. Mark `FAILED` with `AMBIGUOUS_SMTP_OUTCOME`.
- **Reason:** The brief's hard constraint is no duplicates. A duplicate cold email cannot be recalled; a flagged failure can be reviewed.
- **Trade-off:** An email that was in fact not delivered stays unsent until a person acts. The README states this plainly and does not claim exactly-once delivery.

## D-07 Custom Redis slot reservation instead of BullMQ's limiter

- **Options:** BullMQ `limiter`; check-and-retry per job; atomic slot reservation in Lua.
- **Chosen:** Slot reservation in one Lua script. See [RATE_LIMITING.md](RATE_LIMITING.md).
- **Reason:** BullMQ's limiter is per queue, not per sender. Check-and-retry degrades quadratically under a backlog and loses order. Reservation gives each job its send time in one atomic call.
- **Trade-off:** About sixty lines of Lua to own and test. It gets the most thorough tests in the project.

## D-08 Fixed windows

- **Options:** Fixed window; sliding log; token bucket.
- **Chosen:** Fixed windows aligned to the clock, length configurable.
- **Reason:** Matches the brief's wording, makes "next available hour" well defined, and is simple to verify by counting.
- **Trade-off:** Up to twice the limit can be sent in a short span across a boundary. The minimum gap bounds how short that span can be.

## D-09 Compose limits belong to the campaign; counters belong to the sender

- **Options:** Compose fields overwrite the sender's settings; separate per-campaign counters; per-sender counters with a per-email effective limit.
- **Chosen:** Per-sender counters. Effective limit is the minimum of system, sender, and campaign values; effective gap is the maximum.
- **Reason:** The provider's limit is on the mailbox, so the counter must be too. The value typed in the UI is enforced at run time, which makes the rate limit demonstrable from the dashboard.
- **Trade-off:** A campaign's limit means "send only while this sender has sent fewer than N this hour", which includes other campaigns' sends. This is documented.

## D-10 Alert when the limit is reached, not when it is first exceeded

- **Options:** Alert on the send that fills the window; alert on the first email deferred.
- **Chosen:** Alert on the send that fills the window.
- **Reason:** It is the literal reading of "the moment a sender's hourly limit is reached", and it fires once in every saturated hour, including hours filled entirely by a backlog.
- **Trade-off:** An alert can fire when exactly `limit` emails were sent and nothing was deferred. The message then reports zero deferred.

## D-11 Slack incoming webhook through OAuth

- **Options:** `incoming-webhook` scope; `chat:write` with our own channel picker; a pasted webhook URL.
- **Chosen:** OAuth v2 with `incoming-webhook`.
- **Reason:** Real OAuth, least privilege, channel choice handled by Slack, works for private channels.
- **Trade-off:** One channel per connection, and message delivery reports less detail than `chat.postMessage`.

## D-12 Secrets encrypted in the application with AES-256-GCM

- **Options:** Plaintext; application-level encryption; a managed key service.
- **Chosen:** AES-256-GCM with a key from the environment, versioned ciphertext format.
- **Reason:** Protects Slack credentials and SMTP passwords in dumps and backups using only Node's standard library.
- **Trade-off:** The running application holds the key. A key service is the production answer and is out of scope.

## D-13 Server-side sessions in Redis

- **Options:** Server-side session; stateless JWT cookie.
- **Chosen:** `express-session` with a Redis store.
- **Reason:** Logout revokes immediately; Redis is already required.
- **Trade-off:** One Redis read per authenticated request.

## D-14 Recipient files are parsed on the server

- **Options:** Parse in the browser and send addresses; parse on the server and return a preview.
- **Chosen:** A stateless server endpoint parses the upload; the schedule request sends the address list, which is validated again.
- **Reason:** One implementation of parsing and validation, and the backend is the authority on counts.
- **Trade-off:** One extra request per upload.

## D-15 Lists from PostgreSQL, search from Elasticsearch

- **Options:** Serve everything from Elasticsearch; serve lists from PostgreSQL and only search from Elasticsearch.
- **Chosen:** The second.
- **Reason:** Lists show status, which must be current and must work when search is down.
- **Trade-off:** Two read paths in the frontend, selected by whether a query is present.

## D-16 Asynchronous indexing with external versions

- **Options:** Index inline in the request and worker; index through a queue.
- **Chosen:** A `search-index` queue; jobs carry IDs; writes use the row's `version` as the external version.
- **Reason:** Elasticsearch outages cannot affect scheduling or sending; out-of-order jobs cannot regress a document.
- **Trade-off:** Search lags status by roughly a second.

## D-17 A real Ethereal account per sender

- **Options:** One Ethereal account from the environment for all senders; an Ethereal account per sender.
- **Chosen:** Each sender has its own SMTP credentials. A default sender can be seeded from `ETHEREAL_USER` and `ETHEREAL_PASS`; further senders are provisioned through Nodemailer's `createTestAccount()`.
- **Reason:** "Multiple senders" then means separate mailboxes with separate limits, not labels on one mailbox.
- **Trade-off:** Creating a sender needs network access to Ethereal.

## D-18 A non-network mail transport for tests and the load demo

- **Options:** Send every test email to Ethereal; a hand-written fake; Nodemailer's own stream transport.
- **Chosen:** A `MailTransport` interface with two implementations: SMTP (production path) and Nodemailer's stream transport, selected by `MAIL_TRANSPORT`. The stream transport is refused when `NODE_ENV=production`.
- **Reason:** The brief says thousands of Ethereal sends are not required. The stream transport is a real Nodemailer transport, so message construction is exercised, and the 1,000-email test stays fast and deterministic. A smaller set of tests sends through Ethereal for real.
- **Trade-off:** The load test does not measure SMTP latency.

## D-19 Configurable window length

- **Options:** Hard-code one hour; make it configurable.
- **Chosen:** `RATE_LIMIT_WINDOW_MS`, default one hour.
- **Reason:** Rollover can be tested in seconds and shown in a five-minute demo.
- **Trade-off:** A misconfiguration could set a non-hourly window in production. The value is logged at startup.

## D-20 Follow the Figma where it differs from the brief's wording

- **Options:** Build a table with a top header as the text describes; build the mail-style layout the Figma shows.
- **Chosen:** The Figma, with every required data point present. See the table in [PRD.md](PRD.md#8-ui-inventory-from-figma).
- **Reason:** The brief says the layout should closely follow the Figma.
- **Trade-off:** None for the data. Three Figma elements outside the brief are open questions (OQ-1 to OQ-3).

## D-21 Tiptap for the message body

- **Options:** Plain textarea; Tiptap; Lexical; Quill.
- **Chosen:** Tiptap with a small set of extensions matching the Figma toolbar.
- **Reason:** Headless, so it takes the Figma's styling; produces clean HTML.
- **Trade-off:** The largest frontend dependency. Loaded only on the compose route. The server sanitizes its output and does not trust it.

## D-22 TypeScript 6.0, backend as native ES modules

- **Options:** TypeScript 7 (current release) or 6.0; backend as CommonJS, as ES modules with `NodeNext` resolution, or bundled.
- **Chosen:** TypeScript pinned to 6.0.3. Backend is an ES module package compiled by `tsc` with `module: NodeNext`; relative imports carry the `.js` extension.
- **Reason:** `typescript-eslint` 8 supports TypeScript below 6.1, and type-aware linting (unawaited promises in queue code) is worth more here than the newest compiler. `NodeNext` type-checks imports the way Node resolves them, so what compiles also runs, with no bundler in the backend.
- **Trade-off:** Writing `.js` in import paths of `.ts` files looks odd to readers who have not met it. Upgrading to TypeScript 7 waits on the linter.

## D-23 Prisma 7.10 with the pg adapter, snake_case tables, and partial indexes in the schema

- **Options:** Prisma 8 release candidate or 7.10 stable. Prisma's default quoted camelCase identifiers or snake_case. Partial indexes as raw SQL or through Prisma's `partialIndexes` preview feature.
- **Chosen:** Prisma 7.10.0 with `@prisma/adapter-pg`. Tables and columns mapped to snake_case. Partial indexes declared in `schema.prisma` with the preview feature; CHECK constraints as raw SQL in the migration.
- **Reason:** A release candidate has no place in a submission. snake_case is what PostgreSQL tooling and hand-written SQL expect, and it avoids quoting every identifier. Partial indexes written as raw SQL are invisible to Prisma, which then generates a `DROP INDEX` for them in the next migration; declaring them in the schema removes that trap, and `npm run db:diff` confirms there is no drift.
- **Trade-off:** `partialIndexes` is a preview feature and its syntax could change. The cost of that is rewriting three lines. One quirk already met: a predicate written with `IN (...)` is stored by PostgreSQL as `= ANY (ARRAY[...])`, which Prisma reads back as different, so the Sent-view index uses `OR` instead.

## D-24 Request rate limiting: our own Redis store, failing open

- **Options:** `rate-limit-redis` as the store for `express-rate-limit`; a store of our own. On a Redis outage: refuse requests, or let them through.
- **Chosen:** A 40-line store (`RedisRateLimitStore`) that counts a hit, starts the window, and reads the remaining time in one Lua script registered with ioredis. On a store error the request is let through and the error is reported.
- **Reason:** Reading `rate-limit-redis` showed that it loads its script once when the limiter is created; if Redis is unreachable at that moment it keeps the rejected promise and never retries, so limiting stays off until the process restarts, silently. ioredis's `defineCommand` sends the script by hash and re-sends the source whenever Redis does not have it, which removes that failure mode and a dependency. Letting requests through during an outage is the right default for a dashboard: the limit protects against abuse, and losing it briefly is better than locking every user out.
- **Trade-off:** We own the store and its tests (concurrency, shared counters across instances, window expiry, outage). The opposite choice applies to email sending: that limiter fails closed and sends nothing without Redis.

## D-25 CSRF defence: SameSite cookie plus an origin check, no token

- **Options:** Synchronizer or double-submit CSRF tokens; an `Origin` allowlist check; relying on `SameSite` alone.
- **Chosen:** The session cookie is `SameSite=Lax` (Task 4.3), and every non-GET request whose `Origin` header is present and is not the dashboard's is refused with 403. A cross-site request with no `Origin` is refused through `Sec-Fetch-Site`.
- **Reason:** Browsers attach `Origin` to every cross-origin write and page scripts cannot forge it, so the check is as strong as a token without any client-side state or an extra round trip. Two independent layers mean a browser quirk in one does not open the hole.
- **Trade-off:** A write with no `Origin` at all is allowed, which is what lets curl and Postman work. Such a request does not come from a browser page and carries no ambient cookie, so it cannot be a forgery, but the reasoning depends on no state-changing endpoint ever being reachable by GET. That rule is in `CLAUDE.md`.

## D-26 Session store on ioredis, and authentication on the router

- **Options:** `connect-redis`; a session store of our own. A guard applied to each protected route; a guard on the `/api` router.
- **Chosen:** `RedisSessionStore`, about 50 lines implementing `express-session`'s store interface on ioredis. One `requireAuth` guard installed on the `/api` router, with the few public routes registered above it.
- **Reason:** `connect-redis` 10 supports only the `redis` client, and adding a second Redis client next to the one BullMQ requires would mean two connection configurations for one server. Owning the store also lets a Redis failure surface as `503` instead of `500`. A router-level guard denies by default: forgetting to protect a new route is impossible, and a test fails if a route is registered above the guard without being on the list of intended public routes.
- **Trade-off:** We own and test the store. With deny-by-default, an anonymous caller gets `401` for a mistyped path instead of `404`, which is intended: it reveals nothing about which routes exist.

## D-27 Linking a Google account to an existing user by email

- **Options:** Never link (always create a new user); always link on a matching verified email; link only when the existing user has no Google account.
- **Chosen:** The third.
- **Reason:** Linking is needed so that data created before a first login (the development seed) becomes the user's. Always linking is unsafe: a company can reassign an address to a new person, who would then inherit the previous owner's account. Google's guidance is to treat the account ID, not the email, as the identity.
- **Trade-off:** A person whose address was genuinely moved to a new Google account cannot log in and sees `account_conflict`. Resolving that would need an account-recovery flow, which is out of scope.

## D-28 Idempotent scheduling: a client key, a payload hash, and the check before the clock

- **Options:** No idempotency at the API (rely on the UI disabling its button); de-duplicate on a hash of the payload alone; a client-supplied key; a key plus a payload hash.
- **Chosen:** `Idempotency-Key` from the client, unique per user in the database, stored with a SHA-256 of the normalized request. Same key and same hash returns the original result; same key and a different hash is `409`. The lookup runs before any validation that depends on the clock or on current state.
- **Reason:** A hash alone would stop a user from deliberately scheduling the same campaign twice. A key alone would let a client bug reuse a key for a different request and silently get the wrong campaign back. Checking before the clock matters because a retry is by definition later than the original: validated afresh, a request whose start time has since passed would be refused as "in the past" even though it already succeeded. The unique constraint, not the lookup, is what holds under concurrency: of two simultaneous identical requests one insert wins and the other is answered as a replay of it.
- **Trade-off:** A request without the header gets a generated key and is never de-duplicated. The dashboard always sends one.

## D-29 Any invalid recipient fails the whole schedule request

- **Options:** Skip invalid addresses and schedule the rest; reject the request.
- **Chosen:** Reject with `422 INVALID_RECIPIENTS`, listing up to 50. Duplicates, by contrast, are removed and counted.
- **Reason:** The user confirmed a specific number of emails on screen. Scheduling fewer than that without saying so would break the promise that what was confirmed is what is sent. The upload endpoint has already shown them which rows are invalid, so a clean request is easy to produce. Dropping a duplicate changes nothing about who receives the email, so it is safe to do quietly and report.
- **Trade-off:** A client that skips the preview has to clean its list itself.

## D-30 The message body is sanitized once, on write, against an allowlist

- **Options:** Store what the editor sent and escape or sanitize when displaying; sanitize on write; sanitize in both places.
- **Chosen:** Sanitize on write with `sanitize-html` and an allowlist that matches the editor's toolbar. Store the clean HTML and a plain-text rendering.
- **Reason:** The API can be called directly, so the editor is not a trust boundary. Sanitizing on write means every later reader (the dashboard, the search index, the outgoing email) gets safe content without having to remember to make it safe, and an allowlist fails closed when HTML gains a new dangerous feature. Images are not on the list: they are what tracking pixels are made of, and attachments are out of scope.
- **Trade-off:** If the allowlist is later widened, bodies stored before that keep their narrower formatting.

## D-31 Enqueue by asking the database what has no job

- **Options:** Pass the list of emails from the request straight to the queue; an outbox table drained by a poller; a routine that enqueues whatever the database says is not enqueued yet.
- **Chosen:** `enqueuePending`: find scheduled emails with `enqueued_at IS NULL`, add their jobs, mark them. Called after a schedule request commits, on a retried request, and once at API startup.
- **Reason:** The database commit and the Redis write cannot be made atomic, so the gap between them has to be repairable. Working from the rows means the normal path and the repair path are the same code, tested once. It needs no poller: the only triggers are a request and process start. Re-running is harmless because job IDs are derived from email IDs.
- **Trade-off:** One extra indexed read per schedule request. A campaign interrupted before enqueueing waits for a retry or the next API start; no periodic process picks it up, because the brief rules out polling.

## D-32 Processes exit explicitly when shutdown completes

- **Options:** Release every resource and let the event loop empty; call `process.exit` after the last step.
- **Chosen:** Run the shutdown steps in order (stop accepting work, wait for work in progress, close connections), then exit explicitly.
- **Reason:** Found by a test: a startup repair still running when shutdown closed the database reopened the pool, and the process never ended. The repair is now stopped and awaited first, which fixes the cause. The explicit exit remains as the backstop for the same class of problem in a library.
- **Trade-off:** An explicit exit could hide a leaked handle. The lifecycle tests guard against that by asserting that no shutdown step failed and that nothing is logged after `SHUTDOWN_COMPLETED`.

## D-33 An unclassified send failure counts as "may have been sent"

- **Options:** Treat an unknown error from the mail transport as temporary and retry; treat it as permanent; treat it as ambiguous.
- **Chosen:** Ambiguous: mark the email failed with `AMBIGUOUS_SMTP_OUTCOME` and do not retry.
- **Reason:** Retrying is only safe when the server is known not to have accepted the message. An error we cannot explain gives no such knowledge, and the hard requirement is no duplicates.
- **Trade-off:** A bug in the transport fails emails that were never sent. They are visible in the Sent view with a reason, and the error is logged with its cause.

## D-34 Ethereal accounts are created by calling the account endpoint ourselves

- **Options:** Nodemailer's `createTestAccount()`; the same HTTP request made directly.
- **Chosen:** `createEtherealProvisioner` posts to `https://api.nodemailer.com/user`, the endpoint `createTestAccount()` uses, with a ten-second limit, and validates the answer.
- **Reason:** Found by reading Nodemailer 10.0.15: `createTestAccount()` keeps the first account it creates in a module variable and returns it on every later call. Every sender in a process would share one mailbox, which contradicts D-17, and a user's second sender would collide with their first on the unique `(userId, email)`. The cache can only be turned off through an environment variable read when the library is imported. The library call also has no timeout, and this request sits in the login path.
- **Trade-off:** We depend on the shape of an endpoint the library documents only through its own code. The answer is validated field by field, a live test (`npm run test:live -w backend`) creates a real account and logs in with it, and D-17's intent (one mailbox per sender) is what the test asserts.

## D-35 The default sender is ensured at every login, and never blocks it

- **Options:** Create the first sender only on a user's first login; create it lazily when the user first opens the compose page; ensure it on every login. And for each: wait for it, or do it in the background.
- **Chosen:** After every successful login, if the user has no sender, create one and wait for it (bounded by the provisioner's ten-second limit). A failure is logged and the login completes.
- **Reason:** "First login only" leaves a user without a sender forever if Ethereal was down at that moment. Checking on every login costs one count query and repairs itself. Waiting means the dashboard's first request already sees the sender, and nothing is left running in the background that shutdown would have to track. Two logins at once are settled by the one-default-per-user index: the loser's insert is refused and treated as "already done".
- **Trade-off:** A user's very first login takes one HTTPS round trip longer. When two first logins overlap, one Ethereal account is created and never used.

## D-36 The SMTP transport drives the connection itself, one connection per email

- **Options:** Nodemailer's `createTransport()` with a pool per sender (the original plan for Task 7.2); `createTransport()` without a pool; Nodemailer's lower-level `SMTPConnection`, driven step by step, one connection per email; the same with our own connection reuse on top.
- **Chosen:** `SMTPConnection`, one connection per email: connect, log in, send, quit. The transport records the phase the conversation is in (`connect`, `login`, `envelope`, `body`) and every failure carries it.
- **Reason:** The system retries a send only when the server provably did not take the message. Nodemailer's transports cannot support that rule: a connection that drops, or times out, is reported as `code: 'ECONNECTION'` (or `'ETIMEDOUT'`) with `command: 'CONN'` wherever it happened. A drop at `MAIL FROM`, before any of the message was sent, and a drop after the whole body was transmitted are indistinguishable. With them the only choices would be to retry both (risking a duplicate) or neither (never retrying a plain connection timeout). A test in `smtp-transport.test.ts` pins this behavior of Nodemailer 10.0.15, for both its plain and its pooled transport. Driving the connection ourselves, "the body started to leave" is an observed fact: the connection pulls from the message stream only after the server answers `DATA` with its go-ahead.
- **Why no connection reuse:** A sender is limited to 200 emails an hour with at least two seconds between them, so the saving is one TLS handshake every few seconds at most. Reuse would add state that outlives a job (idle connections, their timeouts, stale-connection recovery) to the one piece of code where a mistake means a duplicate email. It also means the decrypted SMTP password never outlives a single send.
- **Correction recorded on purpose:** While planning this I believed the pool also re-sent a message after a mid-send drop. Measuring it showed otherwise: the pool re-queues only when a connection closes silently before the greeting, which is harmless. The decision rests on the reporting problem alone.
- **Trade-off:** One TCP and TLS handshake per email, and about a hundred lines of our own around a lower-level (but documented and exported) Nodemailer class. Message building is still Nodemailer's, shared by both transports through `composeMessage`.

## D-37 The server's reply decides; without one, the phase decides

- **Options:** Classify by Nodemailer's error code (`EAUTH`, `EENVELOPE`, `ECONNECTION`, ...); classify by the SMTP reply code alone; classify by the reply when there is one and by the phase of the conversation when there is not.
- **Chosen:** The third. A 4xx reply is transient and a 5xx reply is permanent, wherever it came. With no reply, a failure before the message body started to leave is transient, and one after is ambiguous.
- **Reason:** Nodemailer's codes describe what the client was doing, not what the server decided: `EAUTH` covers both a wrong password (`535`) and a temporary authentication outage (`454`), and `ECONNECTION` covers both "never connected" and "dropped after the message". The reply code is the server's own verdict and needs no interpretation. Where there is no verdict, the only thing that matters for duplicates is whether the server could have the message, which is exactly what the phase records.
- **A rejected password is permanent at once.** The original design note listed "authentication rejected after retries" under permanent, which could be read as retrying first. A `535` is the server saying the password is wrong, and it will be wrong again in thirty seconds; retrying only delays telling the user. A temporary authentication problem arrives as a 4xx and is retried like any other.
- **Trade-off:** A server that answers 5xx for something that is in fact temporary costs the user a failed email that a retry would have delivered. It is visible in the dashboard with the server's own words as the reason.

## D-38 Process-level tests reach the real worker over TLS, with a certificate made for the run

- **Options:** Run the worker process with the stream transport and count sends in its log; add a setting that lets the worker log in to a mail server without TLS; give the local test mail server TLS and have the worker process trust its certificate.
- **Chosen:** The third. The scripted SMTP server can speak TLS with a self-signed certificate for 127.0.0.1, generated by the `openssl` command when the tests start. A worker process started by a test gets `NODE_EXTRA_CA_CERTS` pointing at it, which is Node's own way to trust an additional certificate.
- **Reason:** The restart and crash tests need two things at once: the real `src/worker.ts`, unchanged and configured as in production, and a mail server the test controls, so that sends are counted where they land and a crash can be timed against the SMTP conversation. A "no TLS" switch would be a way to send passwords in the clear that exists only to be convenient for tests, and one day someone would set it. With this, the application has no such switch, and a test shows the worker refusing the same server when it has not been told to trust it.
- **Trade-off:** The process-level tests need `openssl` on the PATH (present on macOS and on every common CI image). The certificate is created per run and never committed.

## D-39 A claim is judged abandoned by its age, measured against the longest a send can take

- **Options:** Treat any email found in `PROCESSING` by a re-run job as abandoned; treat it as abandoned once the claim is older than the BullMQ lock duration (the original design); once it is older than the longest time an attempt can hold a claim.
- **Chosen:** The third: `SMTP_SEND_TIMEOUT_MS` plus ten seconds. Until then the job waits as a delayed job and looks again.
- **Reason:** A job reaching the processor a second time does not prove its first worker is dead: a long pause loses the lock without killing the process, and a second job for the same email is possible. The lock duration (30 s) is the wrong yardstick, because a healthy send may take up to 60 s; a claim that is 31 s old can belong to a worker that is about to succeed. Marking that email "failed, maybe delivered" would be wrong in the dashboard even though it would not cause a duplicate. The send's own time limit is the one number that bounds how long a live attempt can hold a claim.
- **Trade-off:** An email whose worker really did die mid-send shows as "sending" for about 70 seconds before it is marked failed. The comparison uses the clocks of two machines, so the ten seconds also cover modest clock differences; hosts are assumed to run NTP.

## D-40 The limit on a job losing its worker is applied by the processor, not by BullMQ

- **Options:** Keep BullMQ's `maxStalledCount` at 1; raise it; switch it off and apply the limit in the processor.
- **Chosen:** Switched off (`Number.MAX_SAFE_INTEGER`); the processor fails the email with `JOB_ABANDONED` when the job's stall counter exceeds `MAX_JOB_STALLS` (3).
- **Reason:** Found by reading BullMQ 6.3.11: a job over the limit is failed by the worker before the processor is called. Our code never runs, so the email's row keeps whatever status it had. An email whose worker crashed twice before claiming it would stay `SCHEDULED` forever with a failed job: lost, silently, which is the one thing the brief rules out. The purpose of the limit (a job that kills every worker must not circulate forever) is kept, and now its effect is written where the user can see it.
- **Trade-off:** The limit only works if the processor gets as far as reading the counter, which is its first few lines. A job that could kill a worker before that would circulate; nothing in the job's data can do that, since it holds only identifiers.

## D-41 The limiter's guarantee is a check at release; reservations only decide when to come back

- **Options:** (a) Hand out send times in advance and trust jobs to run at them. (b) Check at send time only, and tell a job that cannot send to try again shortly. (c) Both: keep each waiting email a place, and check the window's count again at the moment of release.
- **Chosen:** (c), in one Lua script. A send is released only if its window has, at that instant, released fewer than the email's limit. A waiting email is kept a place in the earliest window with room, and comes back at that time.
- **Reason:** (a) alone is wrong whenever a job runs late, or two campaigns with different limits share a sender. (b) alone is correct but wasteful: a thousand emails due together would all be told "not now", wake together, and repeat, a quadratic amount of work with no ordering. With (c) the correctness argument is one line of the script and does not depend on the bookkeeping, and each email is delayed once to a time of its own.
- **Departures from the first draft of `RATE_LIMITING.md`, each found while building it:** one hash per sender per window instead of four separate keys; a count of places per window instead of one "next free time" for the sender, which would have let a low-limit campaign push a high-limit one into the next hour; waits returned as durations instead of clock times, so a worker whose clock differs from Redis's cannot spin; reservations keyed by email instead of by email and attempt, because a used place is deleted and a retry should take a new one.
- **Trade-off:** The script computes key names for later windows itself instead of receiving every key as an argument. That is fine on a single Redis, and on Redis Cluster the hash tag keeps all of a sender's keys in one slot, but it is outside what the cluster specification strictly promises. The search for a free window is bounded at 500 windows.

## D-42 Trouble before the claim postpones a job; it does not use an attempt

- **Options:** Let any error in the processor fail the attempt, so BullMQ retries it with backoff up to `EMAIL_JOB_ATTEMPTS` (what the code did until Task 9.4); or treat failures of the steps before the claim (reading the email, asking the limiter, writing the claim) as "not now" and put the job back as a delayed job.
- **Chosen:** The second. Such a job is delayed 15 seconds and tried again, for as long as it takes, and each time is logged as `EMAIL_JOB_POSTPONED` with the dependency that did not answer.
- **Reason:** The attempts are the budget for SMTP: four tries at delivering to a mail server. Spending them on our own database or Redis being away is a category error, and it loses email: with the default backoff the four attempts are over in three and a half minutes, after which the job is failed while its email is still `SCHEDULED`, and nothing would ever send it. Found when writing the test for "the limiter cannot be asked". Before the claim nothing has happened to the email, so trying again later is always safe.
- **Trade-off:** An email whose row can never be read (a bug, not an outage) would be retried every 15 seconds indefinitely instead of ending as a failed job. That is visible as a repeating error in the log, and is preferable to the opposite mistake of silently dropping email during an outage.

## D-43 Slack alerts go through their own queue, worked in the same process

- **Options:** (a) Post to Slack from the email worker when the limiter reports the limit. (b) A `notifications` queue with a separate worker process. (c) A `notifications` queue whose worker runs inside the existing worker process.
- **Chosen:** (c). The email processor adds one small job, with a two-second limit on the add, and goes on with the email whether or not the add worked. A second BullMQ `Worker` in the same process posts to Slack.
- **Reason:** (a) puts an HTTP call to a third party, with its ten-second timeout and its retries, in the middle of sending an email, so that a Slack outage slows email down for exactly the senders that are busiest. With a queue the two cannot affect each other: different jobs, different retries, different failure records. A separate process as in (b) would add a third thing to start and to explain for a job that runs at most once per sender per hour; the isolation that matters is between the queues, and that is the same in (c). Splitting it out later is moving two lines of `worker.ts`.
- **Trade-off:** The alert is delivered at least once, not exactly once: a crash between Slack accepting the message and the event being marked `SENT` repeats it on the retry. For an alert that is the right way round. A job that fails to be added is lost, and the limiter's `alerted` mark means no other send in that window will raise it again; the failure is logged, and the window is still visibly full in the email log.

## D-44 A Slack answer is classified once, in the client, into four outcomes

- **Options:** Let each caller look at the status code and body; or have `postWebhook` return `sent`, `retry`, `revoked`, or `rejected`.
- **Chosen:** The second, mirroring how SMTP failures are classified in one place (D-37). `revoked` is `403`, `404`, `410`, or a body from the list of codes that Slack documents for a webhook that no longer exists. `retry` is `429`, any `5xx`, a timeout, or a network failure. Everything else that is not `2xx` is `rejected`.
- **Reason:** There are two callers (the alert worker and the test endpoint), and the distinction that matters to both is the same: whether to try again, and whether the connection is still any good. A wrong guess in one direction retries for ever against a deleted webhook; in the other it tells a user to reconnect because Slack was briefly down.
- **Trade-off:** A `404` is taken as "the webhook is gone" even though a misrouted request could in principle produce one. The cost of being wrong is that the user is asked to reconnect, which also fixes it.

## D-45 The limiter records which emails each window released

- **Options:** For the "emails deferred" number in the alert: (a) count the sender's `SCHEDULED` rows due before the window ends; (b) delay the alert a second or two so that sends in flight have been claimed; (c) have the limiter script keep, per window, the set of email IDs it released, and leave those out of the count.
- **Chosen:** (c). One `SADD` and one `PEXPIREAT` in the branch of `acquire.lua` that releases a send; the set expires with the window's hash.
- **Reason:** (a) was the first implementation and is wrong with more than one worker: a released email is still `SCHEDULED` until its worker claims it, and when a window fills, its last few sends are all in that state. Three processes reported 12 deferred when 9 were. (b) makes the wrong number unlikely, not impossible, and makes the alert late. The limiter is the only component that knows what was released, and it already runs atomically, so the record is exact whatever the timing.
- **Trade-off:** A second key per sender per window, with at most `limit` IDs in it (about 8 KB for a limit of 200), for the sake of one number in one message. And an email released in the last instant of the previous window and not yet claimed can still be miscounted by one; that needs the limit to be reached within milliseconds of a window opening.

## D-46 A second job for the same window stops, even if the first has not finished

- **Options:** When the alert's record already exists and is still `PENDING`: (a) carry on and post, on the reasoning that it must be this job's earlier try; (b) stop if the job is running for the first time, carry on only if it has run before.
- **Chosen:** (b), using BullMQ's `attemptsStarted`.
- **Reason:** With (a) the unique constraint guaranteed one row and not one message: two jobs for a window running at the same moment both found `PENDING` and both posted. That cannot happen while the job ID layer holds, but each layer is meant to be enough alone. Found by breaking the job ID on purpose.
- **Trade-off:** If the job that made the record is lost for good before posting (removed by hand, say), no other job will take the alert over. It stays `PENDING`, which is visible, and nothing is posted.

## D-47 The Elasticsearch client is pinned to the server's major version

- **Options:** `@elastic/elasticsearch` 9.x (the latest); 8.19.2.
- **Chosen:** 8.19.2, with Elasticsearch 8.19.23 in Compose.
- **Reason:** The client declares its own major version in the `Accept` and `Content-Type` headers of every request, and an 8.x server refuses a 9.x client's. The official client is used, not `fetch`, because it carries the typed request and response shapes and classifies connection and timeout errors, which the error handling here is built on.
- **Trade-off:** Moving to Elasticsearch 9 means bumping both together.

## D-48 Search highlights are returned as text segments, not HTML

- **Options:** (a) Let Elasticsearch wrap matches in `<em>` and render the fragment as HTML in the dashboard. (b) The same with Elasticsearch's HTML encoder switched on. (c) Mark matches with two characters that cannot occur in the text, and have the API return an array of `{ text, match }`.
- **Chosen:** (c). The marks are U+E000 and U+E001, private-use code points, removed from every field at indexing time.
- **Reason:** A subject or a body is text written by a user and sent to someone else's dashboard only in the sense that it is their own, but (a) turns it into markup the moment it is highlighted, and the usual fix for that is `dangerouslySetInnerHTML` plus trust in an encoder two systems away. With (c) there is no HTML at any point: the dashboard renders strings, and React escapes them like any other. The property is local and testable: the segments of a subject always join back to exactly the subject.
- **Trade-off:** The client has slightly more to do than setting `innerHTML`, and the format is ours, not Elasticsearch's.

## D-49 The outage scenario runs with the network cut in every test run, and with the container stopped on request

- **Options:** (a) Stop and start the Elasticsearch container inside the normal suite. (b) Point the client at a dead port. (c) Put a TCP relay in front of the real Elasticsearch that a test can cut and restore, and keep the container version as an opt-in run of the same test body.
- **Chosen:** (c).
- **Reason:** (a) is the most literal, but the container is shared by every test file: a failure between stop and start leaves everything after it failing for an unrelated reason, and it needs Docker access that a CI job with service containers does not have. (b) cannot show recovery, which is the half that matters. With (c) the application sees refused connections and broken sockets, then a working service again, with real retries in between, and the scenario is written once (`search-outage.shared.ts`) so the two runs cannot drift apart. The container run exists so that the claim "with Elasticsearch stopped" has been exercised as stated: `npm run test:outage -w backend`.
- **Trade-off:** The everyday run does not prove that Elasticsearch itself comes back with its data after a restart. The on-request run does.

## D-50 Reindexing writes a new index and moves the alias; it never edits the one in use

- **Options:** Delete and refill the index in place; update documents in place; or fill a new index and switch the alias.
- **Chosen:** The third, followed by a second pass over every email changed since the run began.
- **Reason:** In place, searches see a partly filled index for as long as the run takes, and a document that should no longer exist is never removed. With a new index, searches see the old one, whole, until one atomic `_aliases` request, and then the new one, whole; a failed run changes nothing. The second pass is needed because, during the run, the index worker is still writing changes through the alias to the old index.
- **Trade-off:** Twice the disk space for the length of the run. And a change committed in the instant between the catch-up read and the end of the run reaches the new index only through its own index job, which is the normal path anyway.

## D-51 The queue dashboard exists only with credentials, in every environment

- **Options:** (a) Mount Bull Board openly in development and behind Basic authentication in production. (b) Mount it only when credentials are configured, whatever the environment. (c) Put it behind the application's own session and an admin role.
- **Chosen:** (b). In production it is also read-only.
- **Reason:** With (a), whether the panel is open depends on `NODE_ENV` being set correctly on a machine someone else configured, and a development machine's port 4000 is reachable more often than its owner thinks (a tunnel was pointed at this one during the Slack work). With (b) there is one rule and no way to get it wrong: no password, no panel. (c) needs a notion of roles that nothing else in the assignment has, and the board is a third-party page that knows nothing of our sessions.
- **Consequences that had to be handled:** a browser sends Basic credentials with every request to the site, including one made by a page on another site, so writes are accepted only from the board's own origin; failed logins are rate limited per address while successful requests are not counted, because the page polls; and the router sits before the API's own origin check, which allows only the React dashboard.
- **Trade-off:** A fresh checkout shows no dashboard until two lines are added to `.env`. The example file explains how and cannot contain a default password, by the same test that keeps every other secret out of it.

## D-52 Frontend dependencies

The rule is that no dependency arrives without a reason. The frontend's, as of Phase 13:

| Package | Why | Alternative considered |
| --- | --- | --- |
| `react`, `react-dom` 19 | Required by the brief. | |
| `vite`, `@vitejs/plugin-react` | Development server with a proxy, and the production build. | Next.js: a server-rendered framework for an application that is a client of our own API, behind a login, with nothing to render on a server. |
| `tailwindcss`, `@tailwindcss/vite` 4 | Required by the brief. Version 4 is configured in CSS, which lets the design tokens be the theme. | |
| `clsx`, `tailwind-merge` | `cn()`: conditional class names, and a caller's `className` reliably overriding a component's own. | String concatenation, which leaves the winner to stylesheet order. |
| `@fontsource-variable/inter` | The design's typeface (established by measurement, `DESIGN.md`), served from our own origin. | Google Fonts: a third-party request from every page, and an exception in the Content-Security-Policy. |
| `lucide-react` | The Figma's icons are this family's (clock, send, paperclip, star, chevron). Imported one by one, so only the icons used are bundled. | Hand-drawn SVGs: twenty of them to maintain. |
| `vitest`, `jsdom`, `@testing-library/*` | The same test runner as the backend, with a DOM, and tests written against what a user sees. | Jest: a second runner and a second configuration. |
| `axe-core` (development only) | Accessibility rules run over every screen and state in the tests (D-61). | `vitest-axe`, `jest-axe`: a matcher around the same library. |
| `eslint-plugin-react-hooks` | The two rules that catch real bugs: hooks called conditionally, and effects with missing dependencies. | |

Added later, each in the task that needs it: React Router, TanStack Query, and Radix's dropdown menu (Phases 13 and 14, D-55). For Compose (Phase 16):

| Package | Why | Alternative considered |
| --- | --- | --- |
| `react-hook-form`, `@hookform/resolvers` | Seven fields, validated as they are left and again on submit, with server errors set on the field they belong to, without re-rendering the editor on every keystroke elsewhere. | `useState` per field: the touched, error, and submit states written by hand, seven times. |
| `zod` | The form's rules in one schema that reads like the server's, which is also Zod; the same version as the backend's. | Hand-written checks: the rules would be spread over the handlers. |
| `@tiptap/react`, `@tiptap/pm`, `@tiptap/starter-kit`, `@tiptap/extension-text-align`, `@tiptap/extensions` | The rich-text editor the Figma draws. The starter kit's formats are the server's allowlist almost exactly; alignment and the placeholder are the two additions. | `contenteditable` with `document.execCommand`: deprecated, and different in every browser. Quill and Lexical would do; Tiptap's output is plain semantic HTML with no classes of its own, which is what the allowlist expects. |
| `@radix-ui/react-popover` | "Send Later": opens from the clock, traps nothing, closes on Escape and on a click outside, returns focus. | The dropdown menu already here: a menu holds items, and this holds a date field. |
| `@radix-ui/react-dialog` | The two questions that must be answered before going on: "Discard this email?" and the schedule summary. Focus is kept inside and returned. | `window.confirm`: cannot show the summary the brief asks for, and cannot be styled or tested. |
| `@radix-ui/react-toast` | "250 emails scheduled", announced politely to a screen reader, after the page has changed. | A hand-written live region: the timing and the announcement are where those go wrong. |

## D-53 Design tokens are measured from the rendered Figma, and Tailwind's palette is switched off

- **Options:** (a) Eyeball the Figma and use the nearest Tailwind classes. (b) Ask for a duplicate of the file to read exact values (the file says not to request edit access). (c) Measure the rendered design, pixel by pixel, and encode the results as the only values the stylesheet offers.
- **Chosen:** (c). The method and every measurement are in `DESIGN.md`. `tokens.css` sets `--color-*: initial` (and the same for text sizes, radii, and shadows), so Tailwind's defaults do not exist in this project, and a test fails on any color written elsewhere.
- **Reason:** "Figma-faithful" is a claim, and with (a) it cannot be checked. With (c) it can: the token sheet is rebuilt from tokens alone, captured at the Figma's scale, and compared, and the comparison is in the repository. Switching the defaults off is what keeps it true later: a color that is not in the Figma cannot be used by accident, because there is no class for it.
- **A trap worth recording:** screenshots are color-managed, so a color read from a capture is not the color the page set (`#30993C` is captured as `#3A8C3A`). The first set of tokens was wrong for that reason and was caught only because the application's own green did not look like the Figma's. Colors were then found by rendering candidates and comparing captures.
- **Trade-off:** Values carry a measurement error (stated per token), and two of them, the greens, are poorly determined in one channel. The Figma's contrast choices are kept even where they fail WCAG AA for small text, with the limits listed in `DESIGN.md`.

## D-54 Nothing on a screen looks usable and is not

- **Options:** For parts of the Figma that have no behavior yet, or never will: (a) draw them as they are drawn, working or not; (b) leave them out; (c) draw them, disabled, until they work.
- **Chosen:** By case. The login card's Email and Password fields and its green button are left out (b): nothing will ever be behind them (OQ-1). The top bar's search field and filter icon are drawn disabled with a tooltip (c): Phase 17 gives them behavior, and the layout should not shift when it does. Refresh works from the start. The chevron on the user card, which the Figma draws with nothing behind it, opens an account menu with "Sign out", because signing out has to live somewhere and that is where a user looks.
- **Reason:** A reviewer clicks things. A control that does nothing reads as a bug, and it is one: it is the frontend form of the placeholder implementations the brief forbids. Each test file for these components asserts the disabled state, so that enabling one without giving it behavior fails a test.
- **Trade-off:** The login card is shorter than the Figma's, and the disabled search field is a shade away from the drawn one until Phase 17.

## D-55 The account menu is Radix's dropdown menu

- **Options:** A hand-written popover; Headless UI; `@radix-ui/react-dropdown-menu`.
- **Chosen:** Radix, the one primitive, not the umbrella package.
- **Reason:** A menu's behavior is where hand-written ones fail: focus goes in and comes back, arrows move, Escape closes, the page behind is inert, and it is announced as a menu. Radix does these, styles nothing, and is what the later popovers and dialogs (Send Later, the schedule summary) will use too. The keyboard path is covered by a test, start to finish.
- **Trade-off:** jsdom lacks three DOM methods Radix calls, so the test setup supplies stand-ins; and a query made while the menu is open must pass `hidden: true` to see the page behind it, which Radix has rightly hidden from assistive technology.

## D-56 An email's body is rebuilt from an allowlist, never inserted as HTML

- **Options:** `dangerouslySetInnerHTML`, trusting the server's sanitizer; the same with a second sanitizer in the browser (DOMPurify); a sandboxed `iframe` with `srcdoc`, which is what the task's note had in mind; parsing the HTML into an inert document and building React elements from it.
- **Chosen:** The last (`frontend/src/components/emails/EmailBody.tsx`). `DOMParser` gives a document that is not part of the page, in which nothing runs and nothing loads. The page is given React elements made from it: the sixteen tags the server allows, an `href` on a link only if it parses as http, https, or mailto, and of all styling only the alignment of a paragraph or heading, as a class. No other attribute is ever read.
- **Reason:** The server cleans the HTML before storing it, and the detail view should not depend on that being perfect forever. With no `innerHTML` anywhere, markup that got past the server has no way onto the page: there is nothing for an event handler, a `style`, an image, or a `javascript:` address to arrive through. A sandboxed frame gives a similar guarantee but cannot size itself to its content without `allow-same-origin`, needs the application's fonts and styles copied into it, and is not rendered by jsdom, so its content could not be tested; this is sixty lines, needs no dependency, and has 32 tests, most of them hostile input.
- **Trade-off:** The allowlist is written twice, here and in `backend/src/modules/campaigns/html.ts`. If the server's grows, a new tag is shown as its text until this one is extended. That is the safe direction to be wrong in.

## D-57 Where a list is, is in the address

- **Options:** Page number and filter in component state; in the address (`?page=2`, `?status=failed`).
- **Chosen:** The address. The page arrows and the filter are links.
- **Reason:** A reload, the Back button, a bookmark, and a link sent to someone else all keep the place. The detail view's back arrow returns to the page of the list it was opened from, because the row passes that address along. Nothing has to be synchronised: the address is the state.
- **Trade-off:** An address can name a page that no longer exists, because the worker empties the Scheduled list while someone looks at it. The list corrects the address, in place, to the last page there is.

## D-58 The editor writes only what the server keeps, and its toolbar is above the message

- **Options:** For the formats: Tiptap's starter kit as it comes; the kit cut down to the server's allowlist. For the toolbar: under the first line of the message, where the Figma draws it; above the message.
- **Chosen:** The kit without code, code blocks, horizontal rules, and the trailing empty paragraph, plus alignment for paragraphs and headings. The toolbar is above the message.
- **Reason:** The server removes whatever is not on its allowlist (D-18). An editor that offered a code block would let the user format something that is then not sent as they saw it; so the editor offers exactly paragraphs, three headings, lists, quotes, bold, italic, underline, strikethrough, links, and alignment, and a test feeds it the rest and checks that nothing of it comes out. The Figma's frame shows an empty editor, with the placeholder above the toolbar; once there is text, a toolbar under the first line would either sit in the middle of the message or be pushed down the page by every new line. Above the message it stays where it is.
- **Trade-off:** With an empty editor, the placeholder and the toolbar are in the opposite order to the Figma's, 26 px apart. Two of the Figma's toolbar icons have no counterpart: the attachment-style one (no attachments, OQ-2), and what looks like line spacing, which the allowlist has no way to carry; "Remove formatting" stands in that place.

## D-59 One Idempotency-Key for each visit to Compose

- **Options:** A new key for every press of Send; one key for each visit to the Compose page, sent with every attempt made from it; a key derived from the content of the email.
- **Chosen:** One for each visit (`hooks/useScheduleEmails.ts`), made when the page is opened and thrown away when it is left.
- **Reason:** The case that matters is the request that reached the server and whose answer did not reach the browser. The user sees a failure and presses Send again. With the same key, the server returns the first result and schedules nothing more. With a new key for each press, that is two campaigns and every recipient written to twice. If the user changed the email in between, the server answers `409` for the reused key, and the dialog says that an earlier version went through and points at Scheduled, which is the truth; a key derived from the content would instead schedule the changed email as a second campaign. Coming back to Compose later is a new visit and a new key, so the same email can be sent again on purpose.
- **Trade-off:** After a `409` the form cannot schedule until the page is left and opened again; the dialog says to check Scheduled first. A second click that arrives before React has disabled the button is stopped in the browser by a flag, because the key alone would let the request through and only the server would know it was a repeat.

## D-60 The address says how connecting Slack ended; the server is believed

- **Options:** For `/?slack=connected` and `/?slack=error&reason=<code>`: (a) show a toast for either, from the address alone; (b) ignore the address and let the section's state speak; (c) read the address once, announce a connection only after the status endpoint confirms it, and show a failure in the section until it is dismissed.
- **Chosen:** (c) (`hooks/useSlackOutcome.ts`, `lib/slack-outcome.ts`). The parameters are removed from the address in the same step.
- **Reason:** An address can be written by anyone and is kept by history and bookmarks. With (a), a link could make the dashboard say "Slack connected" when it is not, and a reload would say it again. With (b), a user who cancelled on Slack's screen, or whose attempt expired, comes back to an unchanged page with no word about why. So the address is treated as a hint: "connected" causes the status to be fetched again and the toast names the channel the server reports; the reason code only selects one of our own sentences (the rule of `lib/login-errors.ts`). A failure is not a toast because a toast leaves after six seconds, and the existing rule is that a failure stays where it happened until it is dealt with.
- **Trade-off:** The success toast arrives one request later than it could. A forged `?slack=error` link can still show "Slack was not connected", which is true of that visit and harmless.

## D-61 Accessibility is checked by axe in the tests, by arithmetic on the tokens, and by axe in a browser

- **Options:** A manual audit only; `axe-core` in the component tests; a browser-based runner (Playwright with axe) in the suite.
- **Chosen:** `axe-core` 4.14.0 as a development dependency of the frontend, used directly (`frontend/src/test/a11y.ts`, 25 screens and states in `a11y.test.tsx`), with two things beside it: `styles/contrast.test.ts`, which computes the contrast of every text-and-background pair from `tokens.css`, and keyboard tests (`focus-trap.test.tsx`). axe was also run by hand in a real browser, recorded in the QA log.
- **Reason:** axe finds missing names, wrong roles, and broken ARIA relations in every state a test can reach, including the ones a person would not think to open. It cannot measure contrast in jsdom, which draws nothing; but every color here is a token, so contrast is arithmetic and does not need a browser. A wrapper package (`vitest-axe`, `jest-axe`) would add a matcher and nothing else.
- **Trade-off:** Two of axe's findings are filtered, on specific nodes only. While a menu or dialog is open, Radix marks the page behind it `aria-hidden` and keeps the keyboard out with a focus trap, not by making each control unfocusable; axe reports that as `aria-hidden-focus` (serious) and, with the landmarks hidden, as `region`. They are dropped when the node is one Radix has marked, and what they would mean if true is tested directly: Tab and Shift+Tab stay inside an open dialog. The alternative, making the page `inert` behind every layer, was not done this late: it changes when the focus can move, in three dialogs and two menus. And axe does report `color-contrast` in a browser, for five pairs the Figma itself draws (DESIGN.md, section 3). They are followed as drawn; changing them is a one-line change to a token each, and is the owner's call.

## D-62 Coverage is measured, with V8, and no threshold fails the build

- **Options:** No coverage; `@vitest/coverage-v8`; `@vitest/coverage-istanbul`; either with a minimum percentage that fails the run.
- **Chosen:** `@vitest/coverage-v8` 5.0.3 (the version of Vitest in use) as a development dependency of the backend, behind `--coverage`, with every file under `src/` counted whether or not a test loads it. No threshold.
- **Reason:** The report is for finding code that nothing exercises, which is how `lib/shutdown.ts` was found at 0% in Task 20.1: it runs only in the child processes the restart tests start, and V8 does not instrument a child. V8's collector needs no transform and reports what actually ran. A threshold was left out on purpose: the number that matters here is not the total but whether the dangerous paths (the claim, the limiter, the ambiguous SMTP outcome) are tested, and those are tested by name; a percentage gate invites tests written to move a number.
- **Trade-off:** Unit-only coverage looks low (29% of lines) because most of the application is database, Redis, and queue code that only the integration project can run; the figure to read is the whole suite's. Lines that only a child process executes (`server.ts`, `worker.ts`) stay at 0% in the report although the process-level tests run them for real.

## D-63 The frontend's tests replace `fetch`, and do not use Mock Service Worker

- **Options:** Mock the `services/` modules; replace `fetch` with a small fake backend (`fakeApi`, `frontend/src/test/app.tsx`); Mock Service Worker, which the task plan named, intercepting requests in Node.
- **Chosen:** `fakeApi`, as it has been since Phase 13. Not MSW.
- **Reason:** What MSW was wanted for is that tests run the real client, and they do: `fakeApi` stands in for the network and nothing above it, so `services/api.ts` builds every URL, sends the cookie, reads the envelope, turns failures into `ApiError`, and raises "signed out" on a 401, in every test of every screen. A handler is one line (`'GET /api/emails/sent': () => ok(rows)`); an endpoint nobody set up answers 404 in the API's own shape, so an unexpected request shows; and every request made is recorded for the tests that count them, which is how "a write is never repeated" and "the status is asked for again" are asserted. MSW would give the same coverage through a dependency with its own interception layer and its own lifecycle to set up and reset, to replace forty lines that 780 tests already rely on.
- **Trade-off:** `fakeApi` matches on method and path only, and hands the query string to the handler: a test that cares about a parameter has to look at it. It does not run in a browser, so it is of no use to the end-to-end tests, which use the real API.

## D-64 Hosted, the dashboard and the API are one origin: Vercel passes `/api` and `/auth` on

- **Context:** The first hosted deployment put the dashboard on `vercel.app` and pointed its bundle at the API on `onrender.com` (`VITE_API_BASE_URL`). Three things were wrong at once: the API had no Google credentials (`/login?error=not_configured`), Vercel had no rule for an address that is not a file (that redirect was a 404), and, behind those, the session cookie is `SameSite=Lax` on the API's host, which a page of another site never sends.
- **Options:** (a) Keep two origins and make the cookie `SameSite=None; Secure`. (b) Keep two origins and replace the cookie with a token held by the dashboard. (c) Put both under one custom domain (`app.` and `api.`), which are one site. (d) Have the dashboard's host pass `/api` and `/auth` to the API (`frontend/vercel.json`), as Vite does in development.
- **Chosen:** (d), with the API's rules for it checked at startup (`apiConfigProblems`): `TRUST_PROXY` at least 1 when the dashboard is https, and an https `GOOGLE_CALLBACK_URL` in production.
- **Reason:** (a) gives up the first of the two CSRF layers (D-25) and still fails wherever third-party cookies are blocked, which is Safari, Brave, and private windows today. (b) is the design AUTH.md rejects: a token in the browser, and logout that revokes nothing. (c) is right and needs a domain this submission does not have. (d) changes no line of the application: one origin, one first-party cookie, the same origin check, and the development topology and the hosted one are the same. The startup rules exist because the failure they catch is silent: the API runs, the health check passes, Google signs the user in, and the callback finds no session.
- **Trade-off:** Every API request takes one more hop through Vercel, and the API's address is written in `vercel.json`, which cannot read a variable. `VITE_API_BASE_URL` stays in the client for (c) but the hosted build empties it, so a value left in the Vercel project cannot bring the two origins back. The two startup rules are the API's and not the schema's, so that a worker, which has no HTTP side, is not refused for them.


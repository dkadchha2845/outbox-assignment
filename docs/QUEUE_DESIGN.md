# Queue Design

Status: all three queues implemented (Phases 6 to 11) · 2026-10-07 · BullMQ 6 on Redis 7

## 1. Queues

| Queue | Job | Producer | Purpose |
| --- | --- | --- | --- |
| `email-send` | `send-email` | API | One job per email, delayed until its scheduled time. |
| `notifications` | `rate-limit-alert` | `email-send` worker | One job per sender per window when the hourly limit is reached. |
| `search-index` | `index-campaign`, `index-emails` | API and `email-send` worker | Bulk upserts into Elasticsearch. |

Three queues give failure isolation: a Slack outage or an Elasticsearch outage fills its own queue with retries and cannot fail, slow, or block an email job.

## 2. The `send-email` job

```ts
// jobId: `email-${emailId}`   (BullMQ custom IDs may not contain ':')
interface SendEmailJob {
  emailId: string;
  campaignId: string;
  senderId: string;
  userId: string;
  scheduledAt: string; // ISO, for visibility in Bull Board
}
```

The job carries identifiers, not content. The worker reads subject, body, and recipient from PostgreSQL at send time. This keeps one source of truth, keeps personal data and large bodies out of Redis, and means the Bull Board shows nothing sensitive.

Options:

| Option | Value | Reason |
| --- | --- | --- |
| `jobId` | `email-{emailId}` | Deterministic. Adding a job whose ID already exists is ignored, so a retried enqueue cannot create a second job. |
| `delay` | `max(0, scheduledAt − now)` | BullMQ delayed job. This is the scheduling mechanism. |
| `attempts` | `EMAIL_JOB_ATTEMPTS` (default 4) | Bounded retries for transient SMTP errors. |
| `backoff` | exponential, base 30 s | Gives a struggling SMTP server room. |
| `removeOnComplete` | `{ age: 24 h, count: 10000 }` | Keeps recent history visible in Bull Board without unbounded growth. |
| `removeOnFail` | `{ age: 7 d }` | Keeps failures for inspection. |

Job-ID de-duplication only lasts while the job is still in Redis. After a completed job is removed, the same ID could be added again. The durable guard is the database: the worker's claim only succeeds from `SCHEDULED`, so a job for an already-sent email does nothing.

## 3. Enqueueing

`queue.addBulk` in chunks of 500, after the database transaction commits. Order of operations and the repair for a crash between commit and enqueue are described in [ARCHITECTURE.md](ARCHITECTURE.md#4-scheduling-flow).

One routine does all enqueueing: `enqueuePending` (`backend/src/queues/enqueue.ts`). It does not take a list of emails from the request. It asks the database for scheduled emails that have no job (`enqueued_at IS NULL`), adds jobs for them, and marks them. The same routine therefore serves a new campaign, a retried request, and the one-shot startup repair, and running it twice changes nothing: BullMQ ignores an add for a job ID that already exists, and a test checks that an existing job keeps its creation time and delay.

BullMQ waits for its Redis connection without a limit, so with Redis unreachable `addBulk` would hang the HTTP request. `enqueuePending` puts a five-second limit around it; past that the request fails with `503 QUEUE_UNAVAILABLE`, the emails stay stored, and a retry enqueues them.

Why database first: if jobs were added first and the commit then failed, workers would find jobs for emails that do not exist; and a job with zero delay could run before its row is visible. With database first, the worst case is a row without a job, which is detectable (`enqueuedAt IS NULL`) and repairable without risk, because re-adding is idempotent.

## 4. Processing steps

```
1  load email + campaign + sender
     missing, or status is SENT / FAILED / CANCELLED  → return (no-op)
     status is PROCESSING                             → go to "recovering a claimed email" (§7)
     the sender is inactive, or the job lost its worker too often → claim, mark FAILED, stop
2  limiter.acquire(sender, email, effective limit, effective gap)
     WAIT(waitMs) → job.moveToDelayed(this host's now + waitMs, token); throw DelayedError
     GO(startIn)  → pause startIn ms (at most 500, usually 0) and continue
3  claim: UPDATE Email SET status='PROCESSING', claimToken=$t, attemptCount=attemptCount+1,
                           processingStartedAt=now(), version=version+1
          WHERE id=$id AND status='SCHEDULED'
     0 rows → return (no-op, log EMAIL_CLAIM_SKIPPED)
4  transport.send({ from, to, subject, html, text, messageId: <{emailId}@{domain}> })
5a success   → UPDATE ... SET status='SENT', sentAt, finalizedAt, messageId, smtpResponse, previewUrl
               WHERE id=$id AND status='PROCESSING' AND claimToken=$t
5b transient → UPDATE ... SET status='SCHEDULED', claimToken=NULL, failureReason
               WHERE ... AND claimToken=$t;  throw (BullMQ retries with backoff)
               on the last attempt: mark FAILED instead and throw UnrecoverableError
5c permanent → UPDATE ... SET status='FAILED', failedAt, finalizedAt, failureCode, failureReason; throw UnrecoverableError
5d ambiguous → UPDATE ... SET status='FAILED', failureCode='AMBIGUOUS_SMTP_OUTCOME'; throw UnrecoverableError
6  enqueue search-index job for this email
7  if the limiter reported "limit reached" → enqueue the rate-limit-alert job
```

If the database or the limiter does not answer in steps 1 to 3, the job is put back as a delayed job for 15 seconds and tries again (`EMAIL_JOB_POSTPONED`). Nothing has happened to the email at that point, so this uses up none of its attempts, which are for SMTP, and the job never ends as failed: a job that gave up there would leave its email `SCHEDULED` with nothing left to send it (D-42).

The rate limiter runs before the claim. If it ran after, a job told to wait would have to undo its claim. The cost of this order is that a slot is occasionally spent on an email that turns out to be already handled, which errs toward sending less, never more.

The claim is placed immediately before the SMTP call so that the window in which a crash leaves a row in `PROCESSING` is as short as possible.

`moveToDelayed` followed by `DelayedError` is BullMQ's supported way to put an active job back into the delayed set (`deferJob` in `backend/src/workers/defer.ts`). It does not count as a failed attempt. This is verified against BullMQ 6.3.11: a job allowed a single attempt deferred itself three times and then completed, with `attemptsMade` at 0 on every run.

Failure codes stored on an email (`failure_code`):

| Code | Meaning | Retried? |
| --- | --- | --- |
| `SMTP_PERMANENT` | The mail server refused the message. | No |
| `ATTEMPTS_EXHAUSTED` | Every allowed attempt met a temporary failure. | It was, up to `EMAIL_JOB_ATTEMPTS` |
| `AMBIGUOUS_SMTP_OUTCOME` | The server may or may not have accepted the message, or the transport failed in a way it could not classify. | Never |
| `SENDER_INACTIVE` | The sender was deactivated after the email was scheduled. The mail server is not contacted. | No |
| `JOB_ABANDONED` | The job lost its worker more than three times before the email was ever claimed. Nothing was sent. | No |

If the send succeeds and the database write that records it fails, the write is retried (three times, backing off), not the send. If it still fails, the job ends as unrecoverable and the row stays in `PROCESSING`, which recovery treats as "do not resend" (section 7).

## 5. SMTP error classification

A pure function (`classifySmtpFailure` in `backend/src/modules/mail/classify-error.ts`) decides what a failed send means. It looks at two facts and nothing else.

**1. What the server replied, if it replied.** A reply is the server's own statement about the message, so it always wins, wherever in the conversation it came.

| Reply | Class | Meaning | Action |
| --- | --- | --- | --- |
| 4xx | Transient | "Not now." The server did not take the message. | Reset to `SCHEDULED`, retry with backoff. After the last allowed attempt: `FAILED`, `ATTEMPTS_EXHAUSTED`. |
| 5xx | Permanent | "No." The server refused. | `FAILED`, `SMTP_PERMANENT`. No retry. |

This covers a rejected password (`535`, permanent; `454`, transient), a rejected sender or recipient, greylisting (`450`), and a rejection of the message itself after it was transmitted (`554` permanent, `451` transient: in both the server has said it did not keep it).

**2. If there was no reply, how far the conversation had got.** The connection was never made, dropped, or went silent.

| Phase when it failed | Class | Why | Action |
| --- | --- | --- | --- |
| `connect`, `login`, or `envelope` (up to the server's go-ahead after `DATA`) | Transient | None of the message had left, so the server cannot have it. | Retry with backoff. |
| `body` (the message was handed to the socket) | Ambiguous | The server may have accepted it and the confirmation was lost. | `FAILED`, `AMBIGUOUS_SMTP_OUTCOME`. Never resent. |

Two refinements. A failure with no reply that comes from our own input and would repeat on every attempt (no usable credentials, an address the client itself rejects, an empty message) is permanent when it happens before the body. And an error that did not come from an SMTP conversation at all is ambiguous (D-33).

The bias is deliberate: only what is provably "the server does not have it" is retried.

**Where the phase comes from.** Nodemailer's own transports do not provide it: a dropped connection is reported as `ECONNECTION` with `command: 'CONN'` whether it happened at `MAIL FROM` or after the whole body. So the SMTP transport drives Nodemailer's `SMTPConnection` itself, one step at a time, and records the phase. The switch to `body` is an observed event: the connection starts pulling from the message stream only after the server answers `DATA` with its go-ahead (D-36).

**What is stored.** `failure_reason` holds the server's reply (one line, control characters removed, at most 300 characters) or, when there was no reply, a sentence written by the classifier that says where the conversation failed. A library's error text is never stored or shown.

## 6. Restart behavior

- Delayed jobs are a sorted set in Redis keyed by due time. Stopping the API or the workers does not touch it. Redis runs with AOF (`appendonly yes`, `appendfsync everysec`) and `maxmemory-policy noeviction`, on a Docker volume, so the set also survives a Redis restart.
- When a worker starts, it does nothing special. BullMQ promotes jobs whose time has come and the worker takes them. There is no "load schedule" step and nothing is rebuilt.
- Jobs that came due while every worker was down are promoted immediately on restart. They then pass through the rate limiter like any other job, so a backlog is released at the configured pace instead of in a burst.
- An email planned for 12:00, scheduled at 09:00, with the backend down from 10:00 to 11:00, sends at 12:00.

## 7. Crashes and stalled jobs

BullMQ gives each active job a lock that its worker renews. If the worker dies, the lock runs out (`WORKER_LOCK_DURATION_MS`, 30 s by default) and a surviving worker moves the job back to waiting: a "stalled" job. The next worker to take it runs the processor from the top, and what it finds on the email's row says how far the dead worker had got.

| Crash point | Row status found | Action | Duplicate risk |
| --- | --- | --- | --- |
| Before the limiter call | `SCHEDULED` | Normal processing. | None |
| After the limiter call, before the claim | `SCHEDULED` | Normal processing. The limiter returns the same reservation for the same email, so no extra slot is used. | None |
| After the claim, during or after SMTP | `PROCESSING` | See below. | This is the ambiguous window. |
| After the `SENT` update | `SENT` | No-op. | None |

**Recovering a claimed email (row found in `PROCESSING`).** Being handed the job does not prove the previous attempt is dead: its worker may only have paused long enough to lose the lock, or this may be a second job for the same email. What is certain is how long an attempt can hold a claim: the SMTP conversation is bounded by `SMTP_SEND_TIMEOUT_MS` (60 s), plus a short time to record the result. So the test is the age of the claim, not the lock:

- Claim younger than `SMTP_SEND_TIMEOUT_MS` + 10 s: a live attempt may still be sending. The job is put back as a delayed job until the claim reaches that age, and looks again. It never sends. If the attempt was alive, it will have finished by then and the job finds `SENT`.
- Claim older than that: whoever claimed it is gone, and nobody knows whether the server accepted the message. The row is marked `FAILED` with `AMBIGUOUS_SMTP_OUTCOME`, by an UPDATE that names the claim that was seen, so an outcome recorded in the meantime is never overwritten. It is not resent.

The same path closes the case where a send succeeded and the write recording it kept failing: the job comes back after the claim has aged and gives the row its final status, with the Message-ID in the log.

**A job that keeps losing its worker.** BullMQ has its own limit for this (`maxStalledCount`), but when the limit is reached it fails the job without running the processor, which would leave the email's row as it was, `SCHEDULED` or `PROCESSING`, with no job and no explanation. That limit is therefore switched off, and the processor applies its own (`MAX_JOB_STALLS`, 3): an email whose job has lost its worker more often than that, without ever being claimed, is marked `FAILED` with `JOB_ABANDONED`. Nothing was sent, and the row says so.

**Graceful shutdown.** On `SIGTERM` or `SIGINT` the worker stops taking jobs, waits for active jobs to finish (bounded by a timeout), then closes Redis and PostgreSQL. A clean stop therefore leaves nothing in `PROCESSING`. The API does the same for in-flight requests, and first stops its startup repair at a batch boundary and waits for it, so nothing is still using a connection when it is closed. Both processes exit explicitly once their shutdown steps have completed, so a handle left open by a library cannot keep a finished process alive.

All of this is tested with real worker processes killed by `SIGKILL` at a moment chosen by the mail server (`backend/test/acceptance/worker-crash.test.ts`), and branch by branch in `backend/test/integration/worker/recovery.test.ts`.

## 8. The SMTP exactly-once gap

Two systems are involved, the SMTP server and our database, and there is no transaction spanning them. If the process dies after the server accepts the message and before the row is updated, the application cannot know which happened. Every design must choose a side:

- Retry in that case: at-least-once. The recipient may get the same email twice.
- Do not retry: at-most-once. The email may not have been sent.

This system chooses **at-most-once on ambiguity**, because for cold outreach a duplicate is worse than a gap: it harms sender reputation and cannot be undone, whereas a flagged failure is visible in the dashboard and can be rescheduled by a person who can check the mailbox.

What the system guarantees:

- **Application-level idempotency**: the application will not initiate a second SMTP transaction for an email it has already claimed. This holds across duplicate API requests, duplicate jobs, concurrent workers, retries, stalls, and restarts.

What it does not guarantee:

- **Exactly-once delivery by the provider.** That would need the provider to de-duplicate, or a way to query it for a message. Ethereal offers neither.

What narrows the gap: the claim is taken immediately before the SMTP call; clean shutdowns drain active jobs; every send uses a deterministic `Message-ID` (`<{emailId}@domain>`), so if an operator does resend, a receiving system that de-duplicates on Message-ID can drop the copy.

## 9. Idempotency layers

| Layer | Mechanism | Stops |
| --- | --- | --- |
| API | `Idempotency-Key` header, unique `(userId, idempotencyKey)`, request hash | A double-clicked or retried schedule request creating a second campaign. |
| Database | Unique `(campaignId, recipient)`, unique `bullJobId` | The same recipient twice in a campaign. |
| Queue | Deterministic `jobId` | A second job for the same email. |
| Worker | Conditional `UPDATE ... WHERE status = 'SCHEDULED'` | Two workers, or two attempts, both sending. |
| Limiter | A pending reservation is keyed by email | A job that asks twice (run twice, woken early, handed to another worker) taking two places. |

## 10. Concurrency

`WORKER_CONCURRENCY` sets how many jobs one worker process handles at once. Correctness does not depend on its value or on the number of processes, because the two decisions that matter, "may this sender send now" and "who owns this email", are each a single atomic operation in a shared store (a Lua script in Redis, a conditional update in PostgreSQL).

A job waiting for a rate-limit slot is in the delayed set, not held by a worker, so it does not occupy concurrency. Concurrency is spent only on jobs that are actually sending.

## 11. Bull Board

`@bull-board/express` mounted at `/admin/queues` (`src/http/routes/admin.ts`), showing all three queues with their waiting, delayed, active, completed, and failed jobs.

| Rule | How |
| --- | --- |
| No open dashboard, anywhere | The router is mounted only when both `BULL_BOARD_USER` and `BULL_BOARD_PASSWORD` are set. Without them the path answers `404` in every environment, development included (D-51). |
| A password, checked properly | HTTP Basic (`src/http/middleware/basic-auth.ts`). User and password are both always compared, each in constant time. `401` carries `WWW-Authenticate: Basic realm="ReachInbox queues", charset="UTF-8"`. Every path under the mount is behind it, static files included. The application's own session does not open it. |
| Guessing is slow | Failed requests are limited per address to the login budget (20 a minute), in Redis. Successful ones are not counted, because the page polls for as long as it is open. |
| Looking only, in production | Bull Board's own read-only mode, and in front of it a guard that answers `405` to anything but `GET` and `HEAD`. |
| No writes from other sites | Outside production an operator can retry, pause, and clean. A browser attaches Basic credentials to requests made by any page, so the password does not stop another site from doing the same through the operator's browser. A write is accepted only if the browser says it came from this origin (`Origin` equal to `Host`, `Sec-Fetch-Site: same-origin`). |
| Nothing private on it | By design, not by filtering: a job holds IDs, and a failed search job stores a description of its failure (section 14). |

It is mounted before the access log, the session, the dashboard-origin check, and the API's rate limits. The access log would get a line every few seconds from the page's polling; instead the router logs what matters, `ADMIN_AUTH_FAILED` and `ADMIN_QUEUE_ACTION`. The origin check for the API allows only the React dashboard's origin, and this page is served from the API's own.

Helmet's default headers apply to it unchanged. The plan was to relax the Content-Security-Policy for this route; viewed in a browser, the board loads and runs under the default policy with no console errors, so nothing was relaxed.

`GET /ready` reports the same counts per queue, as numbers only, from `queue.getJobCounts()` at the moment of the request.

## 12. Operational scripts

| Script | Purpose |
| --- | --- |
| `queue:reconcile` | Manual, idempotent: re-adds jobs for `SCHEDULED` emails. For recovery after Redis data loss. Never runs automatically. |
| `search:reindex` | Rebuilds the Elasticsearch index from PostgreSQL. |
| `demo:load` | Schedules N emails with the stream transport and reports spacing, per-window counts, and duplicates. |

## 13. The `notifications` queue

```ts
// jobId: `rl-alert-${senderId}-${windowStart}`   (windowStart in epoch milliseconds)
interface RateLimitAlertJobData {
  userId: string;
  senderId: string;
  emailId: string; // the send that reached the limit
  windowStart: number;
  windowEnd: number;
  limit: number;
}
```

| Setting | Value | Why |
| --- | --- | --- |
| Producer | the `email-send` processor, through `createRateLimitAlerts` | One call with a two-second limit. A failure to add is logged and the email goes ahead. |
| Consumer | `createNotificationsWorker`, in the worker process, concurrency 2 | Alerts are rare (at most one per sender per window) and each is one HTTP request. |
| Attempts | 3, exponential backoff from 10 s | Enough to ride out a brief Slack outage; an alert that is minutes late is still useful, one that is an hour late is not. |
| `removeOnComplete` / `removeOnFail` | kept for a week (completed: at most 10,000) | The job ID is what makes a second add a no-op, so a finished job must outlive its window. The `RateLimitEvent` row is the permanent record. |

The job carries no webhook URL and no message. Both are produced when the job runs, from the database, so nothing secret is in Redis or on the Bull Board, and the connection used is the one that exists at that moment.

The notifications worker is a second BullMQ `Worker` in the same process as the email worker, not a separate process. They share nothing but the process: different queue, different connections for blocking reads, different processor. Slack being slow or down holds up at most two notification jobs and no email job. What it does when a job runs is in [SLACK.md](SLACK.md#5-sending-the-alert).

A `429` from Slack with `Retry-After` moves the job to delayed with `deferJob`, the same helper the email worker uses for the rate limiter, so no worker sleeps and no attempt is used.

## 14. The `search-index` queue

```ts
// index-campaign   jobId: `index-campaign-${campaignId}`
interface IndexCampaignJobData { campaignId: string }
// index-emails     no custom job ID
interface IndexEmailsJobData { emailIds: string[] }
```

| Setting | Value | Why |
| --- | --- | --- |
| Producers | the API (one `index-campaign` per schedule request) and the `email-send` processor (one `index-emails` per send, failure, or deferral), through `createSearchIndexJobs` | Each add has a two-second limit and comes after the database commit. A failure to add is logged and nothing else changes. |
| Consumer | `createSearchIndexWorker`, in the worker process, concurrency 4 | Each job is one or two bulk requests. |
| Attempts | 10, exponential backoff from 7 s: about an hour in all | Far more patient than an email job, because nothing is lost by waiting. An hour without Elasticsearch should end with the index caught up, not with failed jobs. |
| `removeOnComplete` | an hour, at most 1,000 | There is one per change to every email; the index is the record. |
| `removeOnFail` | a week | A job that used up its hour stays visible on the dashboard until `npm run search:reindex` has put the index right. |

The campaign job has an ID made from the campaign, so a repeated schedule request adds nothing. The email jobs have none: each change is news, and two jobs for one email are put in order by the index, not by the queue. Every write carries the row's `version` as an external version, and Elasticsearch refuses one that is not newer than what it holds; the worker counts that refusal as success. So jobs may run late, twice, or in any order, and the index ends the same.

What a job stores when it fails is a description of the failure and nothing from the emails ([ELASTICSEARCH.md](ELASTICSEARCH.md#3-indexing)).

## 15. What this design does not use

No cron library, no BullMQ cron patterns or repeatable jobs, no `setInterval`, no database polling for due emails, and no in-process timers holding the schedule.

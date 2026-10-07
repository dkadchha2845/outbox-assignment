# ReachInbox Email Scheduler

An email job scheduler and dashboard built for the ReachInbox (Outbox Labs) hiring assignment. Emails are scheduled through an API, held as BullMQ delayed jobs in Redis, sent through Ethereal SMTP by a separate worker, throttled per sender across any number of workers, and shown in a React dashboard.

**Status: in development.** The system design is complete; implementation is in progress. This README is replaced by the full setup and architecture guide in Task 24.2.

## Where to look now

| Topic | Document |
| --- | --- |
| Requirements | [docs/PRD.md](docs/PRD.md) |
| System design | [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) |
| Queues, restart safety, idempotency | [docs/QUEUE_DESIGN.md](docs/QUEUE_DESIGN.md) |
| Rate limiting | [docs/RATE_LIMITING.md](docs/RATE_LIMITING.md) |
| Schema | [docs/DATABASE.md](docs/DATABASE.md) |
| REST contract | [docs/API_SPEC.md](docs/API_SPEC.md) |
| Design tokens and how they were measured from the Figma | [docs/DESIGN.md](docs/DESIGN.md) |
| Decisions and trade-offs | [docs/DECISIONS.md](docs/DECISIONS.md) |
| Progress | [docs/TASKS.md](docs/TASKS.md) |

## Layout

```
backend/    Express API and BullMQ workers (TypeScript)
frontend/   React dashboard (TypeScript, Tailwind CSS)
docs/       Design documents and the task tracker
```

## Requirements

Node.js 22 or newer and Docker. The process-level tests also use the `openssl` command, which macOS and the common Linux images already have.

## Delivery guarantees

This section is final; the rest of this README is filled in by Task 24.2.

### What is guaranteed

**The application never starts a second SMTP transaction for an email once it has started one that the mail server may have completed.** This holds across a schedule request sent twice, the same job added twice, any number of workers, retries, a worker killed mid-send, a restart of everything, and Redis losing its data.

Four independent layers enforce it, each stopping a different way an email could go out twice:

| Layer | Mechanism | Stops |
| --- | --- | --- |
| API | `Idempotency-Key`, unique per user | A double-clicked or retried request creating a second campaign |
| Database | Unique `(campaign, recipient)` | The same recipient twice in a campaign |
| Queue | Job ID derived from the email ID | A second job for the same email, while the first is still in Redis |
| Worker | One conditional `UPDATE` that only matches an email still `SCHEDULED` | Two workers, two jobs, or two attempts all sending |

The last one is the one that cannot be bypassed. Redis forgets finished jobs after a while and can lose everything; PostgreSQL remembers that an email was claimed, so a job that turns up again finds nothing to do.

**The schedule survives restarts** because it never lives in a process. It is a sorted set in Redis (with append-only persistence) and rows in PostgreSQL. A worker that starts up rebuilds nothing and re-enqueues nothing; it takes whatever jobs are due.

### What is not guaranteed, and why

**Exactly-once delivery is not guaranteed, and cannot be.** Sending involves two systems, the mail server and our database, with no transaction across both. There is a moment that no design can remove:

```
worker ── message ──▶ mail server          the message has been transmitted
worker ◀── "250 OK" ── mail server         ← if the connection or the worker is lost here,
worker ── status = SENT ──▶ PostgreSQL       nobody can know whether the server kept it
```

If the worker never hears the answer, the server may have stored the message or may not have, and SMTP offers no way to ask afterwards. Every system must then choose:

- **Send again**: the recipient may get the email twice (at-least-once).
- **Do not send again**: the email may not have gone out (at-most-once).

This system chooses **not to send again**. For outreach email a duplicate is the worse error: it cannot be taken back, it annoys a real person, and it damages the sender's reputation. A gap is visible and repairable: the email is marked failed with the code `AMBIGUOUS_SMTP_OUTCOME` and a reason in plain words, and a person can check the mailbox and reschedule.

### Exactly when an email is retried

The rule is: **retry only when the server provably does not have the message.**

| What happened | Could the server have the message? | Result |
| --- | --- | --- |
| Could not connect, connection lost at login, or lost before the message was transmitted | No | Retried with backoff, up to `EMAIL_JOB_ATTEMPTS` |
| The server answered 4xx at any point, including after the message | No (it said so) | Retried with backoff |
| The server answered 5xx at any point | No (it refused) | `FAILED`, `SMTP_PERMANENT`, no retry |
| Connection lost or silent **after** the message was transmitted, before the answer | Unknown | `FAILED`, `AMBIGUOUS_SMTP_OUTCOME`, never resent |
| The worker died after claiming the email | Unknown | `FAILED`, `AMBIGUOUS_SMTP_OUTCOME`, never resent |
| The worker died before claiming the email | No | Sent normally by another worker |

Knowing "before" from "after" needed more than the mail library reports. Nodemailer describes a dropped connection identically wherever it happened, so the transport drives the SMTP conversation step by step and records the moment the message starts to leave (see `docs/DECISIONS.md`, D-36 and D-37).

### What keeps the gap small

- The claim is taken immediately before the SMTP conversation, so the window in which a crash is ambiguous is as short as the send itself.
- On `SIGTERM` a worker finishes the sends in progress and records them before exiting. A deploy leaves nothing half-done; only a hard kill or a lost connection can.
- Every email carries a `Message-ID` derived from its own ID. If a person does resend one by hand, a receiving system that de-duplicates on `Message-ID` can drop the copy.

### How this is tested

None of the following uses a stand-in for the queue, the database, or the SMTP conversation. The mail server is a local one that can be told to fail at an exact point, and sends are counted there, where they land.

| Claim | Test |
| --- | --- |
| Same request, same job, many workers, retries: one send per email | `backend/test/acceptance/at-04-idempotency.test.ts` |
| A job re-added after Redis forgot it, or after Redis lost everything, sends nothing | `backend/test/acceptance/duplicate-job-after-removal.test.ts` |
| API and worker killed with `SIGKILL` and restarted: sent once, at the scheduled time | `backend/test/acceptance/at-03-restart-persistence.test.ts` |
| Worker killed the moment the server has the message: failed as ambiguous, one SMTP conversation ever | `backend/test/acceptance/worker-crash.test.ts` |
| Connection dropped after the message: never resent, even when the server had kept it. Dropped one step earlier: retried and delivered once | `backend/test/acceptance/ambiguous-smtp-outcome.test.ts` |
| Every failure class, at every point in the conversation | `backend/test/integration/worker/smtp-failures.test.ts`, `backend/test/unit/mail/classify-error.test.ts` |
| The same path against the real Ethereal service | `npm run test:live -w backend` |

The reasoning in full is in [docs/QUEUE_DESIGN.md](docs/QUEUE_DESIGN.md), sections 5, 7, 8, and 9.


# Architecture

Status: draft for review · Task 0.3 · 2026-10-06

## 1. Overview

Two Node.js processes share one codebase: an **API** process (Express) and a **worker** process (BullMQ). They communicate only through PostgreSQL and Redis. The HTTP request never sends mail; it writes rows and enqueues delayed jobs. Any number of worker processes can run at once.

```mermaid
flowchart LR
  UI[React SPA] -->|REST, session cookie| API[Express API]
  API -->|rows| PG[(PostgreSQL)]
  API -->|delayed jobs| R[(Redis)]
  R --> W[Worker processes]
  W -->|claim and update| PG
  W -->|atomic slot reservation, Lua| R
  W -->|SMTP| ETH[Ethereal]
  W -->|bulk index| ES[(Elasticsearch)]
  W -->|incoming webhook| SL[Slack]
  API -->|search| ES
  API -->|OAuth| G[Google]
  API -->|OAuth| SL
  API --> BB[Bull Board at /admin/queues]
```

## 2. Processes

| Process | Entry point | Responsibilities |
| --- | --- | --- |
| API | `backend/src/server.ts` | REST endpoints, Google and Slack OAuth, sessions, upload parsing, writing campaigns and emails, enqueueing jobs, search queries, Bull Board. |
| Worker | `backend/src/worker.ts` | Three BullMQ workers in one process: `email-send`, `notifications`, `search-index`. Run several copies to scale. |
| Frontend | `frontend/` (Vite) | Single-page app. In development Vite proxies `/api` and `/auth` to the API so the browser sees one origin. |

## 3. Where state lives

| State | Owner | Why |
| --- | --- | --- |
| Users, senders, campaigns, emails, Slack connections, rate-limit events, audit log | PostgreSQL | Source of truth. Transactional. Constraints enforce integrity. |
| When each job runs | Redis (BullMQ delayed set) | Persistent timer. AOF enabled, `noeviction` policy. |
| Rate-limit counters, slot reservations, alert dedup keys | Redis | Must be shared by all workers and updated atomically. |
| Sessions | Redis | Revocable on logout, shared by API instances. |
| Search documents | Elasticsearch | Derived data. Rebuildable from PostgreSQL at any time. |
| Process memory | Nothing required for correctness | Only caches: the loaded Lua script SHA. SMTP connections are opened per email and not kept (D-36). |

## 4. Scheduling flow

1. `POST /api/emails/schedule` passes auth, rate limit, and Zod validation.
2. The service re-validates and de-duplicates recipients, sanitizes the body HTML, and resolves effective limits.
3. One transaction inserts the campaign and all email rows (`status = SCHEDULED`, `scheduledAt = startAt + i × delay`), in chunks of 1,000 rows.
4. After commit, `enqueuePending` reads the campaign's emails that have no job yet and adds them with `queue.addBulk` in chunks of 500, each with `jobId = email-{emailId}` and `delay = scheduledAt − now`.
5. `enqueuedAt` is set on each chunk once Redis has its jobs.
6. A `search-index` job for the campaign is added.
7. The response returns the campaign ID and the counts.

If the process dies between steps 3 and 5, the rows exist without jobs. Two repairs cover this, neither of which is polling:

- The client's retry with the same `Idempotency-Key` finds the campaign and enqueues whatever has `enqueuedAt IS NULL`. Re-adding an existing job ID is a no-op in BullMQ.
- On API startup, a one-shot repair query enqueues `SCHEDULED` rows with `enqueuedAt IS NULL`. It does not touch jobs already in Redis and does not rebuild the schedule.

## 5. Send flow

For each `email-send` job (details in [QUEUE_DESIGN.md](QUEUE_DESIGN.md)):

1. Load the email with its campaign and sender. If it is missing or already terminal, finish as a no-op.
2. Ask the Redis limiter for a slot ([RATE_LIMITING.md](RATE_LIMITING.md)). If the slot is in the future, move the job back to the delayed set until that time and release the worker.
3. Claim the row atomically: `UPDATE ... SET status = 'PROCESSING' WHERE id = ? AND status = 'SCHEDULED'`. Zero rows updated means another attempt owns it; finish as a no-op.
4. Send through Nodemailer with a deterministic `Message-ID`.
5. Write the outcome (`SENT` with `sentAt` and `messageId`, or `FAILED` with a reason), guarded by the claim token.
6. Enqueue a `search-index` job for the email.
7. If the limiter reported that the hourly limit was just reached, enqueue one `notifications` job for that sender and window.

## 6. Failure isolation

| Dependency down | Scheduling | Sending | Lists | Search | Slack alerts |
| --- | --- | --- | --- | --- | --- |
| Elasticsearch | works | works | works (PostgreSQL) | `503` | works |
| Slack | works | works | works | works | retried, then recorded as failed |
| Ethereal | works | retried with backoff | works | works | works |
| Redis | `503` | paused | works | works | paused |
| PostgreSQL | `503` | paused: jobs wait and try again, no attempt used | `503` | works, possibly stale | paused |

This isolation comes from structure, not from try/catch: indexing and notifications are their own queues with their own retries, so a failure there cannot fail an email job.

## 7. Backend structure

```
backend/
  prisma/
    schema.prisma
    migrations/
    seed.ts
  src/
    config/            env schema (Zod), derived config, constants
    db/                Prisma client, transaction helper
    redis/             ioredis connections, Lua script loader
    http/
      app.ts           Express app factory (no listen, so tests can import it)
      routes/          route tables only
      controllers/     parse request, call service, shape response
      middleware/      auth, error handler, request id, rate limit, origin check, upload
      schemas/         Zod request and response schemas
    modules/
      auth/            Google OAuth service, session helpers
      senders/         service, repository, Ethereal provisioning
      campaigns/       scheduling service, schedule planner (pure), repository
      emails/          repository, status transitions, list and detail queries
      recipients/      CSV and text parser, address validator (pure)
      mail/            MailTransport port, SMTP and stream implementations, error classifier
      rate-limit/      Lua script, limiter service
      slack/           OAuth service, webhook client, alert composer, repository
      search/          index definition, indexer, query builder
      audit/           audit log writer
    queues/            queue definitions, job types, enqueue helpers
    workers/           email-send, notifications, search-index processors
    lib/               crypto (AES-GCM), logger, errors, async handler, time
    server.ts
    worker.ts
  scripts/             reindex, reconcile-queue, load-demo
  test/
    unit/  integration/  acceptance/  helpers/
```

Rules: controllers hold no business logic; services hold no HTTP types; only repositories import Prisma; pure functions (planner, parser, classifier) take no I/O dependencies so they unit-test without infrastructure.

## 8. Frontend structure

```
frontend/src/
  app/               router, providers (QueryClient, toasts), route guards
  pages/             LoginPage, ScheduledPage, SentPage, EmailDetailPage, ComposePage
  components/
    ui/              Button, Input, Pill, Popover, Dialog, Dropdown, Skeleton, EmptyState, ErrorState
    layout/          AppShell, Sidebar, UserCard, TopBar
    emails/          EmailList, EmailRow, StatusPill, TimePill
    compose/         RecipientInput, UploadList, RichTextEditor, SendLaterPopover, ScheduleSummaryDialog
    slack/           SlackSection
    auth/            GoogleButton
  services/          api client (fetch wrapper), one module per resource
  hooks/             TanStack Query hooks per resource
  lib/               date formatting, cn helper, constants
  types/             API types
  styles/            Tailwind entry, design tokens
```

- Routing: React Router. `/login`, `/scheduled`, `/sent`, `/emails/:id`, `/compose`. `/` redirects to `/scheduled`. One route table (`app/router.tsx`), with every path written once in `lib/paths.ts`. Scheduled and Sent are inside the shell; the detail view and Compose are full pages, as the Figma draws them; Compose is loaded when first opened.
- Session: one query on `/api/auth/me` (`hooks/useAuth.ts`) with four states kept apart: loading, authenticated, unauthenticated, and error. A guard around the routes redirects on the second and third and shows a retry on the fourth, because "could not ask" is not "signed out". A `401` on any request is announced by the API client and handled in one place (`app/providers.tsx`): the session and everything fetched under it are dropped from the cache, and the guard shows the login page. Nothing about the session is kept in browser storage. The guard decides what is shown, not what is allowed; the API checks every request.
- API client: `services/api.ts`. A call resolves with the envelope's `data` or rejects with an `ApiError`; a network failure and a response that is not the API's JSON become an `ApiError` too.
- Styling: Tailwind 4 whose theme is the design tokens (`styles/tokens.css`, [DESIGN.md](DESIGN.md)); Tailwind's own palette is switched off.
- Server state: TanStack Query. Lists refetch on the refresh button, on window focus, and on a short interval while the tab is visible. This is UI freshness, unrelated to email scheduling. An open detail view does the same until its email has finished.
- Lists: one table component for both views (`components/emails/`). The page number and the Sent view's status filter are in the address (D-57); the server pages. Each list has four states, all in `EmailListPanel`: skeleton rows in the real rows' geometry, the rows, an empty state, and an error with Retry. A list that has rows and fails to refresh keeps them and says they may be stale.
- Failures: a request that fails becomes an `ErrorState` where its data would have been. An error thrown while a screen renders is caught by an `ErrorBoundary` inside the shell, so the sidebar stays; one outside the shell reaches the route's error page.
- An email's body is never inserted as HTML: it is parsed into an inert document and rebuilt as React elements from the server's allowlist (D-56). Its typography is one stylesheet (`styles/email-body.css`) shared by the detail view and the editor.
- Compose: one React Hook Form whose Zod schema (`components/compose/compose-schema.ts`) mirrors the server's rules and takes the chosen sender's limits. The senders are fetched before the form is mounted. Recipients are chips; an uploaded list is parsed by the server, and typed addresses are checked with a copy of the server's rule (`lib/recipients.ts`). Send validates, shows a summary, and only on confirmation posts, once, with the visit's Idempotency-Key (D-59); a refusal that names a field is put on that field. Leaving with unsent work asks first.
- Rich text: Tiptap, cut down to what the server's allowlist keeps (D-58), with the Figma's toolbar. The server sanitizes the HTML.
- Accessible primitives: Radix (popover, dropdown menu, dialog).
- Search: a `q` query parameter on the list routes switches the data source from the PostgreSQL list endpoint to the Elasticsearch search endpoint.

## 9. Security

| Concern | Measure |
| --- | --- |
| OAuth | State, nonce, and PKCE for Google. Single-use, server-stored state bound to the user for Slack. |
| Sessions | Server-side in Redis. Cookie is httpOnly, SameSite=Lax, Secure in production, 7-day rolling expiry. Session ID regenerated at login. |
| CSRF | SameSite=Lax plus an Origin allowlist check on every non-GET request. |
| Authorization | Every repository query filters by `userId`. Unknown or foreign IDs return `404`, never `403`, to avoid leaking existence. |
| Input | Zod on body, query, and params. JSON body limit. Upload limit and type checks. |
| Stored XSS | Body HTML sanitized on write with an allowlist. The UI renders it only through the sanitized field. |
| Secrets | Environment only. Slack credentials and SMTP passwords encrypted with AES-256-GCM using `ENCRYPTION_KEY`. |
| SSRF | The Slack webhook URL is accepted only from Slack's OAuth response and must be on `hooks.slack.com`. No user-supplied URLs are fetched. |
| Headers and CORS | Helmet. CORS allows only `FRONTEND_URL`, with credentials. |
| Abuse | Redis-backed request rate limits, stricter on auth and schedule routes. |
| Admin | Bull Board behind HTTP Basic credentials from the environment; not mounted in production if they are unset. |
| Logging | pino redaction for cookies, authorization headers, tokens, and passwords. |

## 10. Technology choices

| Area | Choice | Reason |
| --- | --- | --- |
| Monorepo | npm workspaces | npm is the only package manager installed; no extra tooling. |
| HTTP | Express 5 | Required. Version 5 forwards rejected promises to the error handler. |
| ORM | Prisma | Typed queries and migrations. Raw SQL in migrations for CHECK constraints and partial indexes. |
| Queue | BullMQ 5 | Required. Delayed jobs, `addBulk`, `moveToDelayed`, stalled-job recovery. |
| Redis client | ioredis | BullMQ's client. Also used for the limiter and sessions. |
| Search | Elasticsearch 8 with the official client | Required. |
| Mail | Nodemailer | Required for Ethereal. Exposes the SMTP phase on errors, which the classifier needs. |
| Google OAuth | `google-auth-library` | Official. Covers URL generation, code exchange, and ID-token verification. |
| Slack | Plain `fetch` to two endpoints | Only `oauth.v2.access` and the webhook POST are needed. |
| Validation | Zod | One schema language for env, requests, and frontend forms. |
| Logging | pino | Structured, fast, built-in redaction. |
| Tests | Vitest, Supertest, Playwright | One runner for both workspaces; Playwright for the browser flow. |
| Frontend build | Vite | Fast, simple proxy for development. |

Exact versions are pinned when each dependency is installed and recorded in the lockfile.

## 11. Configuration

All environment variables are parsed once at startup by a Zod schema in `config/env.ts`. A missing or malformed value stops the process with a message naming the variable. The full list is in `.env.example` (Task 3.3) and the README.

Variables beyond the list in the brief: `RATE_LIMIT_WINDOW_MS` (default 3,600,000; shortened in tests and optionally in the demo), `MAIL_TRANSPORT` (`smtp` or `stream`; `stream` is refused in production), `EMAIL_JOB_ATTEMPTS`, `MAX_RECIPIENTS_PER_CAMPAIGN`, `MAX_UPLOAD_BYTES`, `LOG_LEVEL`, `ELASTICSEARCH_INDEX`, `SLACK_API_BASE_URL` (test override), `E2E_AUTH_BYPASS_SECRET` (test only).

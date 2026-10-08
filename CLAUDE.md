# CLAUDE.md

Persistent engineering instructions for this repository. Read this first in every session.

## Project objective

A production-grade email job scheduler and dashboard for the ReachInbox (Outbox Labs) hiring assignment: schedule outbound emails through an API, send them through BullMQ delayed jobs and Ethereal SMTP, survive restarts, never send the same email twice, respect per-sender throttling across many workers, and show it all in a Figma-faithful React dashboard.

This is a hiring submission. Reviewers read the code. Priority order: correctness, reliability, architecture, security, testing, maintainability, UX, performance, documentation.

## Mandatory technologies

- Backend: TypeScript, Express.js, BullMQ, Redis, PostgreSQL (Prisma), Elasticsearch, Nodemailer with Ethereal, Google OAuth, Slack OAuth.
- Frontend: React, TypeScript, Tailwind CSS.
- Infrastructure: Docker Compose (PostgreSQL, Redis, Elasticsearch).

## Hard constraints

Never use any of these:

- `node-cron`, `cron`, `agenda`, OS cron, or BullMQ cron patterns
- polling loops, `setInterval`, or chained `setTimeout` as a scheduling mechanism
- database polling to find due emails
- in-memory-only rate limiting or in-memory "last sent" state
- placeholder or fake implementations of Google auth, Slack OAuth, BullMQ, Redis, Elasticsearch, Ethereal SMTP, persistence, rate limiting, queue processing, or idempotency

Scheduling is BullMQ delayed jobs. Rate limiting is an atomic Redis Lua script. PostgreSQL is the source of truth for email state.

Never commit `.env`, credentials, OAuth secrets, Slack tokens, or SMTP passwords. Never log them.

## Workflow: gated tasks

Work one task at a time from [docs/TASKS.md](docs/TASKS.md).

1. Wait for an explicit instruction: `GO PHASE N`, `GO TASK X.Y`, `APPROVE TASK X.Y`, `FIX TASK X.Y`, or `REVIEW TASK X.Y`. Silence is not approval. The user approves by phase (agreed 2026-10-06): `GO PHASE N` covers every task in that phase, done in order, each with its own report and tracker update, then a hard stop at the end of the phase.
2. Before coding, print the `TASK X.Y — STARTING` block: goal, dependencies, expected files, acceptance criteria, approach, risks.
3. Implement only that task. Do not start a later task because it looks easy.
4. Run the tests the task requires. Show the real command and its real output.
5. Print the `TASK COMPLETED` report: purpose, implemented, files changed, database changes, API changes, tests run, results, manual verification, known limitations, security and performance considerations, diff summary, status.
6. Update the task's status in `docs/TASKS.md`. Only one task may be `IN PROGRESS`.
7. Stop and wait.

`REVIEW` means review only, no edits. `FIX` means touch only that task's scope.

Stop and ask when: the architecture is ambiguous, a credential is missing, a change is destructive, a schema change is needed after implementation, acceptance criteria cannot be met, a test fails, requirements conflict, or a hard constraint would have to be broken.

## No fake success

Do not report that something works unless it was exercised:

- Google OAuth: only after a real browser login round trip.
- Slack: only after a real message landed in a real channel. A stubbed HTTP test proves the request shape, not the integration, and must be reported as such.
- Restart persistence: only after a process was really killed and restarted.
- Distributed rate limiting: only after a multi-process test.

If a step was skipped or a test fails, say so with the output.

## Engineering rules

- Layering: routes → controllers → services → repositories. No business logic in route handlers. No Prisma calls outside repositories.
- Every repository method that touches user data takes a `userId` and filters by it.
- Validate every request body, query, and param with Zod. The backend is authoritative; never trust client-side counts or validation.
- Errors go through the central error middleware and use the `{ success, error: { code, message } }` envelope. No stack traces in responses.
- No endpoint that changes state may be reachable by GET (the CSRF defence depends on it; see D-25). OAuth entry points are the only exception and carry their own state parameter.
- Structured logs with pino. Include `emailId`, `campaignId`, `senderId`, `jobId` where relevant.
- Prefer boring and testable over clever. No dependency without a reason recorded in `docs/DECISIONS.md`.
- Frontend: small components, API calls in `services/`, server state in TanStack Query, no file above roughly 250 lines.
- Record every significant architectural choice in [docs/DECISIONS.md](docs/DECISIONS.md) with options, choice, reason, and trade-off.

## Originality

Independent implementation. Do not search for or copy other submissions of this assignment. Official documentation for the libraries is the only external reference.

## Git

Conventional commits scoped by area: `feat(queue): ...`, `test(rate-limit): ...`, `docs(readme): ...`. One logical change per commit. No history rewriting unless asked.

## Figma

- Link: https://www.figma.com/design/kOTwGlESjijCYnMgtHfvfU/Outbox-Labs-Assignment?node-id=59-4050
- The file is view-only and the Figma MCP server refuses it. Do not request edit access (the file says so).
- It opens in the built-in browser. Keyboard shortcuts do not reach the canvas there; use the zoom menu (top right) and drag with the hand tool to pan. At 100% zoom one frame is about 1440 px wide.
- Frame inventory and agreed deviations: [docs/PRD.md](docs/PRD.md#8-ui-inventory-from-figma).

## Document map

| Topic | File |
| --- | --- |
| Requirements | [docs/PRD.md](docs/PRD.md) |
| System design | [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) |
| Task tracker | [docs/TASKS.md](docs/TASKS.md) |
| REST contract | [docs/API_SPEC.md](docs/API_SPEC.md) |
| Schema | [docs/DATABASE.md](docs/DATABASE.md) |
| Queues and workers | [docs/QUEUE_DESIGN.md](docs/QUEUE_DESIGN.md) |
| Throttling algorithm | [docs/RATE_LIMITING.md](docs/RATE_LIMITING.md) |
| Google login and sessions | [docs/AUTH.md](docs/AUTH.md) |
| Search | [docs/ELASTICSEARCH.md](docs/ELASTICSEARCH.md) |
| Slack | [docs/SLACK.md](docs/SLACK.md) |
| Acceptance checklist | [docs/QA_CHECKLIST.md](docs/QA_CHECKLIST.md) |
| Design tokens and Figma measurements | [docs/DESIGN.md](docs/DESIGN.md) |
| Decision log | [docs/DECISIONS.md](docs/DECISIONS.md) |
| Demo | [docs/DEMO_SCRIPT.md](docs/DEMO_SCRIPT.md) |
| Hosted deployment (Vercel, Render) | [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md) |

## Commands

Run from the repository root.

| Command | What it does |
| --- | --- |
| `npm install` | Install both workspaces. |
| `npm run typecheck` | Type-check backend and frontend. |
| `npm run lint` | ESLint with type-aware rules; warnings fail. |
| `npm run format` / `npm run format:check` | Prettier write / check. |
| `docker compose up -d --wait` | Start PostgreSQL, Redis, Elasticsearch and wait until healthy. |
| `docker compose ps` | Show service health. |
| `docker compose down` | Stop; data stays in volumes. `-v` also deletes the data. |
| `npm test` | All tests. Integration tests need the Compose services running. |
| `npm run test:unit -w backend` / `npm run test:integration -w backend` | One test project. |
| `npm run test:acceptance -w backend` | Only the acceptance tests (`test/acceptance`, AT-1 to AT-10 and their companions). They are part of the integration project and need the same services. |
| `npm run test:coverage -w backend` | The whole backend suite with a coverage report (summary on the terminal, HTML in `backend/coverage/`). `npm run test:unit -w backend -- --coverage` does the unit tests alone. Code that only runs in a child process (`server.ts`, `worker.ts`) shows as 0%. |
| `npm run test:live -w backend` | The tests that talk to the real Ethereal service (`*.live.test.ts`). They need the network and create throwaway mailboxes; a plain `npm test` skips them. |
| `npm run db:generate -w backend` | Regenerate the Prisma client (also runs on `npm install`). |
| `npm run db:deploy -w backend` | Apply migrations to `DATABASE_URL`. |
| `npm run db:diff -w backend` | Exit non-zero if the database and `schema.prisma` differ. Run after any migration. |
| `npm run search:reindex -w backend` | Rebuild the search index from PostgreSQL into a new index and switch the alias to it. Safe while the application is running. |
| `npm run load:demo -w backend` | One large campaign through real worker processes, with what the limiter did. Needs `DATABASE_URL` and `REDIS_URL` of its own: it refuses a queue that holds jobs. `-- --late 15` starts the workers to a backlog; `-- --clean` removes what it made. |
| `npm run perf:db -w backend` | Fill `DATABASE_URL` to 100,000 emails under a user of its own, then time the dashboard's reads and print their plans. `-- --clean` removes what it added. Refuses in production. |
| `npm run test:outage -w backend` | The tests that really stop and start containers (`*.docker.test.ts`). The Elasticsearch outage test takes Elasticsearch away from everything else for about half a minute; a plain `npm test` runs the same scenario with the network cut instead. The Redis restart test starts a Redis container of its own and touches nothing else. |
| `npm run db:seed -w backend` | Idempotent development seed. Refuses in production. Creates two real Ethereal mailboxes on first run (needs the network; without it the senders are created without mailboxes and a later run fixes them). |

| `npm run dev -w frontend` | Start the dashboard on port 5173, proxying `/api` and `/auth` to the API on 4000. The token sheet is at `/tokens` (development only). |
| `npm run test:coverage -w frontend` | The frontend suite with a coverage report (summary on the terminal, HTML in `frontend/coverage/`). |
| `npm run build -w frontend` / `npm test -w frontend` | Type-check and build the dashboard / run its tests (Vitest, jsdom, Testing Library). |
| `npm run dev -w backend` | Start the API with reload (reads the root `.env`). |
| `npm run dev:worker -w backend` | Start a worker with reload. It sends through SMTP by default; `MAIL_TRANSPORT=stream` builds each message and transmits nothing. |
| `npm run build -w backend` then `npm run start -w backend` / `npm run start:worker -w backend` | Compile and run the API / a worker as in production. |

## Backend conventions (established in Phase 3)

- Configuration: only `src/config/env.ts` reads `process.env` (lint-enforced). Add a variable to the Zod schema there, to `Config` in `src/config/index.ts`, and to `.env.example`; a test fails if the example and the schema differ.
- Errors: throw an `AppError` (helpers in `src/lib/errors.ts`) for anything the client should be told. Anything else becomes a generic 500 and is logged. Never forward a library's error message to a client.
- Validation: wrap handlers in `validated({ body, query, params }, handler)` from `src/http/middleware/validate.ts`.
- Responses: `sendSuccess(res, data, { status, meta })`.
- Logging: `logger.info({ event: 'EMAIL_SENT', emailId, ... })`. The `event` must be in `src/lib/log-events.ts`; add new events there. Never pass secrets, request bodies, or query strings to the logger.
- Database errors: classify with `databaseErrorKind()` and `violatedConstraint()` from `src/db/errors.ts`; do not match on message text.
- Redis: `createRedis`/`connectRedis` in `src/redis/client.ts` are for request/response work and fail fast. BullMQ gets its own connections (Phase 6).
- Tests: `useTestApp()` gives the real app on the test database and test Redis, both emptied before each test, plus `logs` to assert on what was logged. `startProcess()` runs an entry point as a real child process. Read response envelopes with `dataOf()` and `errorOf()`.
- New API routes go in `src/http/routes/api.ts` **below** `router.use(requireAuth(...))`. A public route goes above it and must be added to `PUBLIC_API_ROUTES` in `test/integration/auth/authorization.test.ts`, and to `DOCUMENTED_API_ENDPOINTS` there if it is protected.
- In a handler, get the signed-in user with `currentUser(req)`. Pass `user.id` to every repository call that touches user-owned data.
- Tests sign in with `loginAs(app)` or `twoUsers(app)` (the test-only login route). Use `useGoogleStub()` only when the test is about the Google flow itself.
- Constant-time comparison for any secret: `constantTimeEqual` in `src/lib/secure-compare.ts`.
- Secrets stored in the database go through `createSecretBox(config.encryptionKey)` (`src/lib/crypto.ts`) with a context string that names the row and field, for example `sender:<id>:smtp-password`.
- Sending limits are combined only in `src/modules/rate-limit/effective-limits.ts`: minimum of the limits, maximum of the delays. A user-supplied value outside the allowed range is rejected with the bound stated, never clamped.
- Email status changes go through the transition methods of `src/modules/emails/email.repository.ts` and nothing else. Each is one conditional UPDATE; act on its boolean result.
- Recipient lists are run through `classifyRecipients` on the server every time, whatever the client already validated.
- HTML from the client goes through `cleanBody` (`src/modules/campaigns/html.ts`) before it is stored.
- Only repositories import Prisma. A service that needs a transaction asks its repository for one method that does the whole thing (see `createWithEmails`).
- Queue and worker (Phase 6):
  - All enqueueing goes through `enqueuePending` (`src/queues/enqueue.ts`), which works from database rows with `enqueued_at IS NULL`. Never add email jobs from a request's own list.
  - The only place the job ID format is written is `emailJobId` (`src/queues/names.ts`).
  - The worker's logic is `createEmailProcessor` (`src/workers/email-send.processor.ts`); `email-send.worker.ts` is only BullMQ wiring. Test logic by calling the processor, behavior by starting workers with `useTestWorkers`.
  - A mail transport reports failure as `MailSendError` with kind `transient`, `permanent`, or `ambiguous`. Only `transient` is ever retried. Anything unclassified is treated as `ambiguous`.
  - SMTP goes through `createSmtpTransport` (`src/modules/mail/smtp.transport.ts`), which drives Nodemailer's `SMTPConnection` step by step and records the phase. Do not replace it with `nodemailer.createTransport()`: its errors do not say whether the message body had been sent (D-36). Both transports build the message with `composeMessage`.
  - What an SMTP failure means (retry, fail, never resend) is decided only in `classifySmtpFailure` (`src/modules/mail/classify-error.ts`), from the server's reply and the phase. Never retry a failure whose phase is `body` and that has no reply. Do not match on Nodemailer's error message text.
  - To make an SMTP failure happen in a test, use the scripted server (`useSmtpServer` in `test/helpers/smtp-server.ts`): `server().at('BODY', 'drop')`, `server().at('RCPT', '450 ...')`.
  - Tests that need the real API or worker as a process use `useProcesses()` (`test/helpers/process.ts`), which kills whatever a test started; stop one with `kill(process)` (SIGKILL by default) and read its log with `loggedEvents(process, 'EMAIL_SENT')`. To let a worker process send to the scripted server, start the server with `useSmtpServer({ tls: true })` and give the process `NODE_EXTRA_CA_CERTS: server().caFile` (D-38). These tests need the `openssl` command. Never add a setting that lets the worker skip TLS.
  - An email found in `PROCESSING` is never sent. The processor (`recoverClaimed`) waits until the claim is older than `config.worker.claimStaleAfterMs`, then marks it `FAILED`/`AMBIGUOUS_SMTP_OUTCOME` under the claim token it saw (D-39). Do not shorten that wait below the SMTP send time limit.
  - BullMQ's `maxStalledCount` stays switched off: at its limit BullMQ fails a job without calling the processor, leaving the row unsettled. The processor's `MAX_JOB_STALLS` is the limit (D-40).
  - Every send asks the limiter first (`createSendLimiter`, `src/modules/rate-limit/limiter.ts`; the logic is `acquire.lua`). The worker sends only on an explicit `go`. On `wait` it defers the job by the duration given; never turn that into a clock time taken from Redis. The limits passed in come from `emailLimits` and nowhere else.
  - A failure before the claim (reading the email, the limiter, writing the claim) calls `postpone`, which defers the job; it must not throw, because a thrown error uses one of the email's SMTP attempts and after the last one strands the email (D-42).
  - In-process worker tests get `noLimit()` by default; pass `limiter: limiters.create({ windowMs })` from `useTestLimiters()` when pacing is the subject. Process-level tests always run the real limiter: give them `MIN_SEND_DELAY_MS: '0'` and a campaign with `delayMs: 0` unless pacing is the subject.
  - A process-level test whose subject is the build runs the compiled entry points: `await buildBackend()` in `beforeAll`, then `processes.start('dist/worker.js', env)`. A `.js` entry is run by Node alone. Anything the build must copy that is not TypeScript (today: `acquire.lua`) needs to be loaded by such a test, or the first deploy is its test.
  - `LATE_GRACE_MS` (`limiter.ts`) is one second, and the backlog test in `limiter-gap.test.ts` is what it is for. Raising it brings back "everyone come back at the same moment" for any outage shorter than the new value; after changing it run `npm run load:demo -w backend -- --late 15`.
  - To make a running job wait, use `deferJob` (`src/workers/defer.ts`). Never sleep in the worker to wait for a time. The one exception is the limiter's `startInMs`, which is at most half a second and is what makes the gap exact (`INLINE_WAIT_MAX_MS`).
  - Anything started at process startup that uses the database or Redis must be registered as a shutdown step and awaited before those connections close.
  - `docker compose exec -T ...` reads stdin; in a shell loop give it `</dev/null` or it eats the loop's input.
- Slack (Phase 10):
  - Everything said to Slack goes through `createSlackClient` (`src/modules/slack/client.ts`). Act on the `WebhookOutcome` it returns (`sent`, `retry`, `revoked`, `rejected`), never on a status code.
  - A webhook URL or token is read only with `connections.readSecrets(userId)`, at the moment it is used. Never cache a connection, put a webhook URL in a job, or log one.
  - The email worker never calls Slack. It calls `alerts.limitReached(...)`, which adds a job to the `notifications` queue; a failure there must not stop the email.
  - The only place the alert job ID format is written is `rateLimitAlertJobId` (`src/queues/names.ts`).
  - Tests use `useSlackStub()` (`test/helpers/slack-stub.ts`): the real client over real HTTP against a local stand-in. Passing them shows what we send, not that Slack accepts it; say so in reports.
- Search (Phase 11):
  - Elasticsearch is reached only through the alias (`config.elasticsearch.index`), and every write passes `require_alias`. Never write to a concrete index name except in the reindex.
  - A search request is built only by `buildSearchRequest(userId, params)` (`src/modules/search/query.ts`), which writes the user filter itself. Never build a query elsewhere, and never put user text anywhere but in a query's value.
  - Never log, rethrow, or store an Elasticsearch error object: it carries the request, and the request carries emails. Use `describeSearchError(error)`; in a job, throw `SearchIndexJobError`.
  - After changing an email's row, tell the index with `searchIndex.emailsChanged([id])`, after the commit, inside a try/catch that only logs. Indexing is never part of scheduling or sending.
  - Jobs carry IDs; the indexer reads the row and writes it with its `version` as an external version. Any new write to an email row must go through a repository method that increments `version`.
  - Highlights leave the API as `{ text, match }` segments. Never return HTML built from email content.
  - A mapping change means raising `INDEX_VERSION` and running `npm run search:reindex -w backend`.
  - Tests use `useTestSearch()` (`test/helpers/search.ts`): the real Elasticsearch, alias `emails-test`, emptied before each test. To take Elasticsearch away in a test, put the client behind `startTcpProxy` (`test/helpers/tcp-proxy.ts`) and `cut()` it.
- Queue dashboard and readiness (Phase 12):
  - Bull Board is mounted by `adminRouter` (`src/http/routes/admin.ts`) and only when `config.bullBoard` is set. Never add a way to mount it without credentials, and never mount anything else under `/admin` without the same `basicAuth`.
  - It sits before the access log and the API's origin check on purpose. Anything added to that router needs its own answer to "what if another site makes the browser send this?".
  - Whatever a job stores (data, return value, failure reason) is shown on the dashboard. Keep jobs to IDs.
  - A new queue goes into `QueueSet` (`src/queues/queue-set.ts`); the dashboard and `/ready` then show it.
- Frontend (Phase 13):
  - A color, font size, radius, or shadow is written only in `frontend/src/styles/tokens.css`, each traced to a Figma element in `docs/DESIGN.md`. Tailwind's own palette is switched off; `tokens.test.ts` fails on a hex value, a palette class, or an arbitrary color class anywhere else.
  - Join class names with `cn()` (`frontend/src/lib/cn.ts`). A new `--text-*` size must be added to its list.
  - Colors read from a screenshot are not the page's colors: captures here are color-managed. To match a Figma color, render a candidate and compare captures (the method is in `docs/DESIGN.md`, section 1).
  - Imports in the frontend have no file extension (bundler resolution); the backend keeps `.js`.
  - Installing a package while the Vite dev server runs leaves its dependency cache stale ("Outdated Optimize Dep"): restart the `web` preview.
  - Every call to the backend goes through `api` (`frontend/src/services/api.ts`), from a module in `services/`, used by a TanStack Query hook in `hooks/`. No `fetch` in a component. Handle failures as `ApiError`; never show a response body the API did not write.
  - The session is `useAuth()` and nothing else. Never keep a user, a token, or "signed in" in `localStorage`, `sessionStorage`, or component state. Do not handle `401` in a screen: it is handled once, in `app/providers.tsx`.
  - "Could not ask the server" is not "signed out". A screen that cannot load shows a retry, not the login page.
  - Paths come from `paths` (`frontend/src/lib/paths.ts`); routes are added to the table in `app/router.tsx`, inside `RequireAuth` unless a signed-out visitor is meant to see them.
  - Tests of screens use `renderApp(path)` and `fakeApi(...)` (`frontend/src/test/app.tsx`): the real routes, guards and providers over a replaced `fetch`. An endpoint the test did not set up answers 404, so an unexpected request shows.
  - A test that checks the page after a query changes must wait for the component to hear of it; asserting straight after the request resolves can pass for the wrong reason.
  - Nothing on a screen may look usable and do nothing (D-54). A control whose behavior comes in a later phase is rendered `disabled`, and a test asserts that it is.
  - Menus, popovers, and dialogs are Radix primitives. While one is open the page behind it is hidden from the accessibility tree, so a test that looks behind it passes `hidden: true`.
  - Text taken from the address bar is never shown. A query parameter selects one of our own sentences (see `lib/login-errors.ts`) or is ignored.
  - To compare a screen with the Figma, capture it at one screenshot pixel per CSS pixel: set `document.documentElement.style.zoom = innerWidth / 800` first (the pane's width varies). Replace any real user's name, address, or data with the Figma's sample text before a capture that will be committed.
  - A class that names a color, text size, radius, or shadow must name a token: `tokens.test.ts` fails on `bg-hover` or `shadow-xl`, which Tailwind accepts and which draw nothing here. A new text-and-background pair goes into `styles/contrast.test.ts`.
  - A new page that shows data gets a row in `pages/states.test.tsx`: loading, empty, error, populated.
  - A list of codes that the API sends and the dashboard has sentences for (login errors, Slack reasons) is a runtime list in its backend service, and a backend unit test compares it with the frontend's table and the document's. Add the code in all three.
  - A new screen or state gets a scenario in `test/a11y.test.tsx` (axe over the whole document). Wait for the state itself, not for a control that is already there.
  - The sidebar is on the page from 1024 px and in `SidebarDrawer` below it; `fakeViewport(false)` (`test/app.tsx`) makes a test narrow. Anything that must happen whether or not the sidebar is open belongs in `AppShell`, not in a sidebar section.
  - A dialog opened by state uses `components/ui/Dialog.tsx`, which returns the focus to what opened it; Radix alone would not, without a `Trigger`.
  - Slack in the dashboard is `SlackSection` and its three siblings in `components/layout/`. `?slack=` is read by `useSlackOutcome`; "connected" is announced only after the status endpoint agrees (D-60).
- Hosted deployment (D-64):
  - Hosted, the browser talks to one origin: `frontend/vercel.json` passes `/api` and `/auth` to the API and serves the application for everything else. Never point the hosted bundle at the API's own host (`VITE_API_BASE_URL`): the session cookie is `SameSite=Lax` and would not be sent. A new path prefix the API serves to browsers goes into `vercel.json`, the Vite proxy, and `deployment.test.ts`; `/admin` never does.
  - A configuration rule that is only about HTTP goes in `apiConfigProblems` (`src/config/index.ts`), not in the schema: the worker reads the same environment.
  - "The hosted site works" is reported only after the checks in `docs/DEPLOYMENT.md`, section 5, on the hosted address.
- When a test passes on the first run, break the code on purpose once to see it fail.

## Database workflow

- `prisma migrate dev` refuses to run without a terminal. To add a migration: change `schema.prisma`, run `npx prisma migrate diff --from-config-datasource --to-schema prisma/schema.prisma --script` in `backend/` to get the SQL, save it as `prisma/migrations/<UTC timestamp>_<name>/migration.sql` (append any hand-written CHECK constraints), then `npm run db:deploy -w backend` and `npm run db:diff -w backend`.
- Never edit a migration that has been committed. Add a new one.
- Partial indexes go in `schema.prisma` (`where: raw("...")`). Write predicates the way PostgreSQL stores them: use `a OR b`, not `IN (...)`, or Prisma reports drift forever.
- CHECK constraints are raw SQL in migrations and are catalogued in `docs/DATABASE.md` section 3a. Each needs a test in `backend/test/integration/db/constraints.test.ts`.
- Tests use `TEST_DATABASE_URL`, whose database name must end in `_test`. The suite applies migrations to it before running and truncates all tables before each test.
- Email IDs are generated in the application (`newId()`), because `bullJobId` must equal `emailJobId(id)` and a CHECK constraint enforces it.

## Local environment notes

- Docker runs through Colima (`colima start`). Starting it also starts another project's containers (`aegis-*`), which hold host ports 5432 and 6379. Leave them alone.
- Because of that, the git-ignored root `.env` on this machine sets `POSTGRES_PORT=5433` and `REDIS_PORT=6380`. The committed defaults are the standard ports. Connection strings on this machine must use 5433 and 6380.
- Elasticsearch is on the default 9200.
- TypeScript is pinned to 6.0.3; do not bump it to 7 until `typescript-eslint` supports it.

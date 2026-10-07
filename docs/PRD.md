# Product Requirements Document: ReachInbox Email Scheduler

Status: draft for review · Task 0.2 · 2026-10-06

## 1. Product

A web application that lets a signed-in user schedule a batch of outbound emails to a list of leads and watch them go out. Scheduling is durable, sending is throttled per sender, and every email is sent at most once.

## 2. Problem

Businesses doing cold outreach need to send large numbers of emails at chosen times without tripping the sending limits of their mail provider. A scheduler that loses jobs on restart, sends duplicates, or bursts past provider limits damages sender reputation and loses leads.

## 3. Target user

A sales or growth operator who needs to:

- sign in with Google
- upload a list of leads
- write one email
- choose when sending starts, how far apart emails go, and how many go per hour
- see what is scheduled and what was sent
- search past emails
- get a Slack message when a sender hits its hourly limit

## 4. Main journey

```
Google login → Dashboard → Compose → Upload CSV → Validate addresses
  → Configure start time, delay, hourly limit → Confirm → Schedule
  → PostgreSQL → BullMQ delayed jobs → Worker → Redis rate limiter
  → Ethereal SMTP → PostgreSQL update → Elasticsearch → Dashboard refresh
```

## 5. User stories

| ID | Story |
| --- | --- |
| US-1 | As a user, I want to sign in with Google, so that I do not manage another password. |
| US-2 | As a user, I want to see my name, email, and avatar and be able to log out, so that I know which account I am using. |
| US-3 | As a user, I want to upload a CSV or text file of leads, so that I can schedule outreach without typing recipients. |
| US-4 | As a user, I want to see how many addresses are valid, invalid, and duplicated before I schedule, so that I know exactly what will be sent. |
| US-5 | As a user, I want to pick a start time, a delay between emails, and an hourly limit, so that sending matches my provider's limits. |
| US-6 | As a user, I want a confirmation summary before scheduling, so that I do not schedule the wrong batch. |
| US-7 | As a user, I want to see scheduled emails with their time and status, so that I can check what is pending. |
| US-8 | As a user, I want to see sent and failed emails with their time and status, so that I can check delivery. |
| US-9 | As a user, I want to search my emails by recipient, subject, or body, so that I can find a specific email. |
| US-10 | As a user, I want to choose which sender an email goes from, so that I can spread volume across mailboxes. |
| US-11 | As a user, I want to connect Slack and get a message when a sender hits its hourly limit, so that I know sending has been deferred. |
| US-12 | As a user, I want my scheduled emails to still go out after a server restart, so that I can trust the schedule. |
| US-13 | As an operator, I want a live queue dashboard, so that I can see waiting, delayed, active, completed, and failed jobs. |

## 6. Functional requirements

### Authentication

- FR-1: Real Google OAuth 2.0 login (authorization code with PKCE). No mock.
- FR-2: After login the user lands on the dashboard.
- FR-3: The UI shows the user's name, email, and avatar.
- FR-4: Logout destroys the server session and returns to the login screen.
- FR-5: Every API route except health and the OAuth endpoints requires a session.

### Senders

- FR-6: A sender is an explicit database row owned by a user: email, display name, SMTP configuration, optional hourly limit, optional minimum delay.
- FR-7: A user can have several senders. A new sender is backed by a real Ethereal account.
- FR-8: Compose lets the user choose the sender.

### Compose and scheduling

- FR-9: Compose accepts subject, rich-text body, recipients, start time, delay between emails, and hourly limit.
- FR-10: Recipients come from a `.csv` or `.txt` upload and from manual entry.
- FR-11: The backend parses the upload and returns counts and lists of valid, invalid, and duplicate addresses. The UI shows these.
- FR-12: Before submit, the UI shows a summary: number of emails, start time, delay, hourly limit.
- FR-13: `POST /api/emails/schedule` validates everything again on the server, stores one campaign and one email row per recipient, and creates one BullMQ delayed job per email.
- FR-14: Email `i` (zero-based) is planned for `startAt + i × delay`.
- FR-15: The request is idempotent by `Idempotency-Key`.

### Sending

- FR-16: A worker process, separate from the API, sends each email through Nodemailer to Ethereal SMTP.
- FR-17: The worker records status, sent time, SMTP message ID, and failure details.
- FR-18: Worker concurrency is configurable by environment variable.
- FR-19: A minimum delay between sends is enforced per sender across all workers.
- FR-20: An hourly limit is enforced per sender across all workers.
- FR-21: When the hourly limit is reached, remaining emails are moved to the next window with capacity. None are dropped or failed.
- FR-22: An email is never sent twice by the application.
- FR-23: Scheduled emails survive a restart of the API, the workers, or both, and send at their planned time.

### Dashboard

- FR-24: Scheduled view lists recipient, subject, scheduled time, and status, with loading, empty, and error states and server-side pagination.
- FR-25: Sent view lists recipient, subject, sent time, and status (`sent` or `failed`), with the same states.
- FR-26: An email detail view shows the full email, its status history fields, and a link to the Ethereal preview when available.
- FR-27: The sidebar shows counts for scheduled and sent.

### Search

- FR-28: Emails are indexed in Elasticsearch when scheduled and when their status changes.
- FR-29: `GET /api/search/emails` searches recipient, subject, and body, and filters by status, sender, and date range. Results are limited to the signed-in user's emails.

### Slack

- FR-30: "Connect Slack" starts a real Slack OAuth v2 flow. The backend stores the resulting credentials per user, encrypted.
- FR-31: The UI shows connection status and supports disconnect and reconnect without a redeploy.
- FR-32: When a sender reaches its hourly limit, the backend posts a real Slack message, once per sender per window.
- FR-33: With Slack not connected, or Slack failing, email processing continues unaffected.

### Operations

- FR-34: A Bull Board dashboard is served at `/admin/queues` behind authentication.

## 7. Non-functional requirements

| Area | Requirement |
| --- | --- |
| Durability | Schedule state lives in PostgreSQL and Redis (AOF on). Nothing required for correctness lives only in process memory. |
| Idempotency | Enforced at four levels: API key, database constraints, deterministic job IDs, atomic status claim in the worker. |
| Concurrency | Correct with any number of worker processes and any `WORKER_CONCURRENCY`. |
| Configurability | Concurrency, minimum delay, hourly limit, window length, retry count, upload limits come from validated environment variables. |
| Isolation | Elasticsearch or Slack being down must not stop scheduling or sending. |
| Type safety | TypeScript strict mode on both sides. No `any` without a comment explaining why. |
| Testability | Unit, integration, and end-to-end suites runnable locally against Docker Compose. |
| Accessibility | Labelled inputs, keyboard-reachable controls, visible focus states. |

## 8. UI inventory from Figma

Read from the view-only Figma file on 2026-10-06. Seven frames, each about 1440 px wide.

| Frame | Contents |
| --- | --- |
| Login Screen | Centered card: "Login" title, "Login with Google" button on a light-green fill, an "or sign up through email" divider, Email ID and Password inputs, solid green "Login" button. |
| Homepage, Scheduled | Left sidebar: "ONB" wordmark, user card (avatar, name, email, chevron), outlined green "Compose" pill, "CORE" section with Scheduled (count 12, active on light green) and Sent (count 785). Main area: rounded search field, filter icon, refresh icon. Rows: "To: John Smith", an orange pill with a clock icon and the time ("Tue 9:15:12 AM"), bold subject, grey body preview, star icon. |
| Homepage, Sent | Same shell with Sent active. Rows carry a grey "Sent" pill in place of the time pill. |
| Homepage, email detail | Back arrow, subject as title, star, archive, and delete icons, avatar. Sender line with initial avatar, "to me", date. Body. Two image attachments with name and size. |
| Compose New Email (1) | Full page, not a modal. Back arrow and title. Top right: paperclip, clock, outlined green "Send" pill. Fields: From (sender dropdown), To, Subject, "Delay between 2 emails", "Hourly Limit", rich-text editor with a toolbar (undo, redo, text size, bold, italic, underline, align, lists, indent, quote, strikethrough). A "Send Later" popover from the clock: "Pick date & time" field, presets Tomorrow, Tomorrow 10:00 AM, Tomorrow 11:00 AM, Tomorrow 3:00 PM, Cancel and Done. |
| Compose New Email (2) | Same page with "Upload List" (green, upload icon) at the right of the To row, the button reading "Send Later", and an image attachment below the editor. |
| Compose New Email (3) | Same page with recipient chips in To (three green-outlined chips and "+4"). |

### Where the Figma and the brief differ

| Topic | Figma | Brief | Proposed resolution |
| --- | --- | --- | --- |
| List layout | Mail-style rows | "Table" with four columns | Follow the Figma. Each row carries the four required values (email, subject, time, status) in a semantic table so the data contract is met. |
| User info | Sidebar user card | "Top header" | Follow the Figma. Logout lives in the user card's dropdown. |
| Email and password login | Present | Only Google OAuth is required | Open question OQ-1. |
| Attachments | Present in compose and detail | Not mentioned | Open question OQ-2. |
| Star, archive, delete | Present | Not mentioned | Open question OQ-3. |
| Slack | Absent | Required | Add an "INTEGRATIONS" sidebar section in the same visual idiom as "CORE". |
| Sender management | Only the From dropdown | Multiple senders required | "Add sender" entry at the bottom of the From dropdown. |
| Start time | "Send Later" popover | "Start time" field | Follow the Figma. "Send" means start now; choosing a time switches the button to "Send Later". |
| Confirmation summary | Absent | Required by the operating prompt | A confirmation dialog on Send, styled from the existing popover. |

## 9. Acceptance criteria

Each maps to an automated acceptance test in [QA_CHECKLIST.md](QA_CHECKLIST.md).

| ID | Criterion |
| --- | --- |
| AT-1 | Scheduling a future email creates a database row with status `SCHEDULED` and a BullMQ delayed job with ID `email-{emailId}`. |
| AT-2 | The worker processes the job, an SMTP send occurs, and the row has status `SENT`, a `sentAt`, and a `messageId`. |
| AT-3 | After the API and worker are killed and restarted before the scheduled time, the email still sends, once, at the scheduled time. |
| AT-4 | Submitting the same schedule request twice yields one campaign, one job per email, and one send per email. |
| AT-5 | With a limit of 2 per window and 5 emails, 2 send in the first window and the rest are deferred. None are lost. |
| AT-6 | With three worker processes and many emails, no email is sent twice and no window exceeds the limit. |
| AT-7 | With a 2-second minimum delay, consecutive sends for a sender are at least 2 seconds apart by the limiter's clock. |
| AT-8 | With Slack connected, hitting the limit posts one message. With Slack disconnected, hitting the limit posts nothing and sending continues. |
| AT-9 | Search by recipient, by subject, and by status each return the matching emails and only the caller's emails. |
| AT-10 | `/admin/queues` requires credentials and shows live queue counts. |

## 10. Edge cases

- Empty file, file with only a header, file with no email-like column.
- Byte-order mark, CRLF line endings, quoted fields, trailing commas, ragged rows.
- Non-UTF-8 or binary content with a `.csv` extension.
- Addresses differing only by case or surrounding whitespace (treated as duplicates).
- A recipient list above `MAX_RECIPIENTS_PER_CAMPAIGN`.
- Start time in the past, or far in the future.
- Hourly limit above the configured ceiling, delay below the configured floor.
- Hourly limit of 1; delay of 0 at the campaign level (the floor still applies).
- Two campaigns on the same sender with different limits.
- A schedule request retried while the first is still in flight.
- A sender deactivated while emails are still scheduled.
- A window boundary falling between reservation and send.
- Body HTML containing scripts or event handlers.

## 11. Failure modes

| Failure | Required behavior |
| --- | --- |
| API crashes after the database commit and before enqueue | Emails with no job are detected by the one-shot startup repair and by an idempotent client retry. Nothing is lost. |
| Worker crashes before claiming an email | Job is retried. Email is sent once. |
| Worker crashes after SMTP accepted and before the database update | Outcome is ambiguous. The email is marked `FAILED` with code `AMBIGUOUS_SMTP_OUTCOME` and is not resent automatically. See [QUEUE_DESIGN.md](QUEUE_DESIGN.md#8-the-smtp-exactly-once-gap). |
| SMTP 4xx or connection refused | Retried with backoff. |
| SMTP 5xx | Marked `FAILED` with the response. No retry. |
| Redis restarts | AOF restores delayed jobs. Workers reconnect. |
| Redis unavailable | API returns `503` for scheduling. Workers pause. No sends happen without the limiter. |
| PostgreSQL unavailable | API returns `503`. Workers put each job back to try again shortly; no email's attempt is used and none is given up on. |
| Elasticsearch unavailable | Scheduling and sending continue. Search returns `503 SEARCH_UNAVAILABLE`. Index jobs retry and catch up. |
| Slack unavailable or token revoked | Alert job retries or marks the connection revoked. Email jobs are untouched. |

## 12. Security requirements

OAuth state, nonce, and PKCE validation; server-side sessions in httpOnly, SameSite=Lax cookies (Secure in production); per-user authorization on every query; Zod validation on every input; upload size and type limits; HTML sanitization of email bodies; secrets only in environment variables; Slack and SMTP credentials encrypted at rest with AES-256-GCM; CORS restricted to the configured frontend origin; Helmet headers; Redis-backed API rate limiting; log redaction; Bull Board behind authentication. Details in [ARCHITECTURE.md](ARCHITECTURE.md#9-security) and [AUTH.md](AUTH.md).

## 13. Performance requirements

- Scheduling 1,000 recipients is one HTTP request, chunked bulk inserts in one transaction, and `addBulk` calls of 500 jobs.
- Target: the schedule endpoint returns in under 3 seconds for 1,000 recipients on a laptop.
- List endpoints are paginated on the server with a maximum page size of 100 and use indexed queries.
- Elasticsearch writes use the bulk API.
- Jobs waiting for a rate-limit slot sit in the delayed set and do not occupy worker concurrency.

## 14. Observability requirements

Structured JSON logs with these event names: `EMAIL_JOB_STARTED`, `EMAIL_RATE_LIMITED`, `EMAIL_RESCHEDULED`, `EMAIL_CLAIM_SKIPPED`, `EMAIL_SENT`, `EMAIL_FAILED`, `EMAIL_AMBIGUOUS`, `SLACK_ALERT_SENT`, `SLACK_ALERT_SKIPPED`, `SLACK_ALERT_FAILED`, `ELASTICSEARCH_INDEXED`, `ELASTICSEARCH_INDEX_FAILED`. Each carries `emailId`, `campaignId`, `senderId`, and `jobId` where they apply. A request ID is attached to every HTTP log line and returned in error responses. `/health` and `/ready` endpoints. Bull Board for queue state.

## 15. Demo requirements

A five-minute recording covering login, compose with CSV upload, the scheduled and sent views, Bull Board, a restart, the rate limit, and a live Slack message. Script in [DEMO_SCRIPT.md](DEMO_SCRIPT.md).

## 16. Out of scope

- Email and password accounts, password reset, multi-factor login
- Teams, roles, or sharing between users
- Attachments (pending OQ-2)
- Per-recipient personalization or template variables
- Open, click, bounce, or reply tracking
- Editing a campaign after scheduling
- Real providers (Gmail, SES, SendGrid); only Ethereal
- Recurring campaigns
- Deployment to a cloud environment
- Mobile-first layout (the UI is desktop-first and must not break on narrow screens)

## 17. Open questions

| ID | Question | Recommendation |
| --- | --- | --- |
| OQ-1 | The Figma login card has email and password fields. Build them? | No. Ship Google only and leave the fields out. A non-working form would be a fake control, and a real one is a second auth system the brief does not ask for. **Built that way in Phase 14 (2026-10-07)**; the user was told before the phase began and can still ask for the fields. |
| OQ-2 | The Figma shows attachments. Build them? | No for the first pass. Leave the paperclip out and list attachments as a stretch task after Phase 21. |
| OQ-3 | Star, archive, delete in the Figma? | Leave star and archive out. Offer "cancel scheduled email" as a stretch task, since the `CANCELLED` status and job removal already exist in the design. |
| OQ-4 | Approval granularity: about 125 tasks against a 48-hour deadline. | **Resolved 2026-10-06:** approval is by phase (`GO PHASE N`), with per-task reports and tracker updates kept. |

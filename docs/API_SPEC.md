# API Specification

Status: draft for review · Task 0.6 · 2026-10-06

Base URL in development: `http://localhost:4000`. All `/api/*` routes need a session cookie unless marked public. Access is denied by default: without a session, any path under `/api`, whether or not it exists, returns `401`.

## 1. Conventions

### Envelope

Success:

```json
{ "success": true, "data": { }, "meta": { } }
```

`meta` appears only on paginated responses.

Error:

```json
{
  "success": false,
  "error": {
    "code": "VALIDATION_ERROR",
    "message": "hourlyLimit must be between 1 and 200",
    "details": [{ "path": "hourlyLimit", "message": "Too big: expected <= 200" }],
    "requestId": "01JC..."
  }
}
```

`details` is optional. Stack traces and internal error messages are never returned.

### Status codes

| Code | Used for |
| --- | --- |
| 200 | Successful read, or an idempotent replay |
| 201 | Resource created |
| 204 | Success with no body |
| 302 | OAuth redirects |
| 400 | Malformed request (bad JSON, wrong content type) |
| 401 | No valid session |
| 404 | Not found, including resources owned by another user |
| 409 | Idempotency key reused with a different payload; state conflict |
| 413 | Upload or body too large |
| 415 | Unsupported upload type |
| 422 | Well-formed request that fails validation |
| 429 | Request rate limit exceeded (`Retry-After` header set) |
| 502 | An upstream service (Slack, Ethereal) returned an error |
| 503 | A required dependency is unavailable |

### Error codes

`BAD_REQUEST`, `VALIDATION_ERROR`, `UNAUTHENTICATED`, `METHOD_NOT_ALLOWED`, `NOT_FOUND`, `CONFLICT`, `IDEMPOTENCY_KEY_REUSED`, `PAYLOAD_TOO_LARGE`, `UNSUPPORTED_FILE_TYPE`, `INVALID_FILE`, `INVALID_RECIPIENTS`, `TOO_MANY_RECIPIENTS`, `RATE_LIMITED`, `ORIGIN_NOT_ALLOWED`, `OAUTH_STATE_MISMATCH`, `OAUTH_FAILED`, `NOT_CONFIGURED`, `MAILBOX_PROVIDER_ERROR`, `UNSUPPORTED_MEDIA_TYPE`, `SLACK_NOT_CONNECTED`, `SLACK_ERROR`, `SEARCH_UNAVAILABLE`, `QUEUE_UNAVAILABLE`, `SERVICE_UNAVAILABLE`, `INTERNAL_ERROR`.

### Pagination

Query parameters `page` (default 1) and `pageSize` (default 25, maximum 100).

```json
"meta": { "page": 1, "pageSize": 25, "total": 785, "totalPages": 32 }
```

### Request rate limits

Counted in Redis. General API: 300 requests per minute per session. `POST /api/emails/schedule`: 10 per minute per user. Auth routes: 20 per minute per IP address.

## 2. Health (public)

| Method | Path | Response |
| --- | --- | --- |
| GET | `/health` | `200` if the process is up. |
| GET | `/ready` | `200` when PostgreSQL and Redis respond; `503` otherwise. Reports Elasticsearch as `up` or `down` in `checks.elasticsearch` but does not fail on it: without it only search is unavailable. Also reports, under `queues`, how many jobs each queue holds: `{ "email-send": { "waiting": 0, "delayed": 7, "active": 0, "completed": 3, "failed": 0 }, "notifications": {...}, "search-index": {...} }`, or `null` if the counts could not be read in two seconds. Numbers only. |

## 3. Authentication

### `GET /auth/google` (public)

Starts Google login. Stores state, nonce, and the PKCE verifier in a pre-login session and redirects to Google.

### `GET /auth/google/callback` (public)

Query: `code`, `state`. Validates state, exchanges the code, verifies the ID token, upserts the user, starts the session, and redirects to `FRONTEND_URL`. On failure redirects to `FRONTEND_URL/login?error=<code>`; the codes are listed in [AUTH.md](AUTH.md#2-login-flow).

### `GET /api/auth/me`

```json
{
  "success": true,
  "data": {
    "id": "0192...",
    "email": "oliver.brown@domain.io",
    "name": "Oliver Brown",
    "avatarUrl": "https://lh3.googleusercontent.com/..."
  }
}
```

`401 UNAUTHENTICATED` without a session.

### `POST /api/auth/logout` (public)

Destroys the session and clears the cookie. `204`. Idempotent: also `204` when there is no session.

## 4. Senders

### `GET /api/senders`

```json
{
  "success": true,
  "data": [
    {
      "id": "0192...",
      "email": "maud.kessler@ethereal.email",
      "displayName": "Oliver Brown",
      "isDefault": true,
      "isActive": true,
      "limits": { "hourlyLimit": 200, "minDelayMs": 2000 },
      "bounds": { "maxHourlyLimit": 200, "minDelayMs": 2000 }
    }
  ]
}
```

`limits` are the sender's effective values. `bounds` are the system ceiling and floor, which the compose form uses for validation hints. SMTP credentials are never returned.

### `POST /api/senders`

Creates a sender backed by an Ethereal mailbox of its own, created on the spot. The exception is a user's first sender when the server has `ETHEREAL_USER` and `ETHEREAL_PASS` set: it uses that account.

A user normally has a first sender already: one is created for them when they log in (see [AUTH.md](AUTH.md)).

```json
{ "displayName": "Oliver (Sales)", "hourlyLimit": 100, "minDelayMs": 3000 }
```

`hourlyLimit` and `minDelayMs` are optional and may only be stricter than the system's: a larger limit or a shorter delay is rejected with `422` and the bound stated. Unknown fields are rejected. `201` with the sender. The user's first sender becomes their default.

Errors: `409 CONFLICT` at 20 senders; `502 MAILBOX_PROVIDER_ERROR` when Ethereal could not create a mailbox (nothing is stored; try again); `503 NOT_CONFIGURED` when mailbox provisioning is switched off on the server.

### `PATCH /api/senders/:id`

Updates `displayName`, `hourlyLimit`, `minDelayMs`, `isDefault`, or `isActive`. `200` with the sender.

- `hourlyLimit: null` or `minDelayMs: null` removes the sender's own value, so the system value applies.
- `isDefault` accepts only `true`: a default is replaced by choosing another, which clears the flag on the previous one.
- `409 CONFLICT` when deactivating the default sender, or making an inactive sender the default.
- `404` for an unknown sender and for one that belongs to another user. Senders cannot be deleted, only deactivated.

## 5. Recipients

### `POST /api/emails/recipients/parse`

`multipart/form-data` with one field, `file` (`.csv` or `.txt`, UTF-8, at most `MAX_UPLOAD_BYTES`). Stateless: nothing is stored.

```json
{
  "success": true,
  "data": {
    "counts": { "rows": 270, "valid": 250, "invalid": 8, "duplicates": 12 },
    "valid": ["ada@example.com", "..."],
    "invalid": [{ "row": 14, "value": "bob@", "reason": "INVALID_SYNTAX" }],
    "duplicates": [{ "row": 31, "value": "ada@example.com" }],
    "detectedColumn": "email",
    "truncated": { "invalid": false, "duplicates": false }
  }
}
```

`valid` is complete. `invalid` and `duplicates` are capped at 100 entries each for display, with `truncated` flags; `counts` are always exact.

Parsing rules: a byte-order mark is stripped; if a header row names an email column (`email`, `e-mail`, `email address`, case-insensitive) that column is used, otherwise the first column whose cells mostly look like addresses; `.txt` files may separate addresses by newline, comma, semicolon, or whitespace; addresses are trimmed and lowercased before comparison; blank rows are ignored.

An address is compared in lowercase. `Name <address>` is accepted and unwrapped. Quoted names, IP-address domains, and non-ASCII local parts are rejected as invalid. The file's name only selects the parser; its declared content type is ignored; a file whose content is not UTF-8 text is refused whatever it is called. A file whose rows are all invalid is a normal `200` result with `valid: []`.

Errors: `400 BAD_REQUEST` (more than one file, a file in another field, or extra form fields), `413 PAYLOAD_TOO_LARGE`, `415 UNSUPPORTED_FILE_TYPE` (not `.csv` or `.txt`), `422 VALIDATION_ERROR` (no file attached), `422 INVALID_FILE` (not UTF-8 text, empty, or no addresses found), `422 TOO_MANY_RECIPIENTS` (more unique valid addresses than `MAX_RECIPIENTS_PER_CAMPAIGN`).

## 6. Scheduling

### `POST /api/emails/schedule`

Header: `Idempotency-Key`, 8 to 128 characters from letters, digits, and `_ . : -` (a UUID is the usual choice). Optional; the server generates one if absent, in which case retries are not de-duplicated. Limited to 10 requests per minute per user.

```json
{
  "senderId": "0192...",
  "subject": "Meeting follow-up",
  "bodyHtml": "<p>Hi, just wanted to follow up on our meeting.</p>",
  "recipients": ["ada@example.com", "grace@example.com"],
  "startAt": "2026-10-06T10:30:00.000Z",
  "delaySeconds": 2,
  "hourlyLimit": 200
}
```

| Field | Rules |
| --- | --- |
| `senderId` | An active sender owned by the caller. |
| `subject` | 1 to 200 characters after trimming, on a single line. |
| `bodyHtml` | 1 character to 100 KB. Sanitized on the server against an allowlist (paragraphs, headings, lists, quotes, bold, italic, underline, strike, links, text alignment); everything else, including scripts, images, and event handlers, is removed. Must contain visible text after sanitizing. |
| `recipients` | 1 to `MAX_RECIPIENTS_PER_CAMPAIGN` addresses. Validated again on the server. Duplicates are removed and counted. Any invalid address fails the request. |
| `startAt` | ISO 8601 or `null` for now. No more than 60 seconds in the past, no more than one year ahead. |
| `delaySeconds` | Number (decimals allowed), at least the sender's minimum delay, at most 3600. |
| `hourlyLimit` | Integer, at least 1, at most the sender's hourly limit. |

`201`:

```json
{
  "success": true,
  "data": {
    "campaignId": "0192...",
    "scheduledCount": 250,
    "duplicatesRemoved": 12,
    "firstSendAt": "2026-10-06T10:30:00.000Z",
    "lastPlannedSendAt": "2026-10-06T10:38:18.000Z",
    "effective": { "delayMs": 2000, "hourlyLimit": 200 },
    "replayed": false
  }
}
```

`lastPlannedSendAt` is the planned time of the last email before rate limiting. With 250 emails and a limit of 200 per hour, the last 50 will be moved into the next window at run time.

Idempotency: the same key with the same payload returns `200` with the original result and `"replayed": true`. The same key with a different payload returns `409 IDEMPOTENCY_KEY_REUSED`. Keys are per user. The check happens before any rule that depends on the clock, so a retry that arrives after the start time has passed still gets the original result. Two identical requests arriving at the same moment create one campaign: one answers `201`, the other `200`.

Unknown fields are rejected, and so is any attempt to supply a count: the server stores what it validated and reports that.

Other errors: `422 VALIDATION_ERROR`, `422 INVALID_RECIPIENTS` (with up to 50 offending values in `details`), `422 TOO_MANY_RECIPIENTS`, `404 NOT_FOUND` (sender), `429 RATE_LIMITED`.

`503 QUEUE_UNAVAILABLE` means the campaign and its emails were stored but their queue jobs could not be created because Redis was unreachable. Nothing is lost: retrying the request with the same `Idempotency-Key` creates the jobs and returns the original result, and the API also does this by itself the next time it starts. No email is sent before its job exists.

## 7. Email lists

### `GET /api/emails/scheduled`

Emails with status `SCHEDULED` or `PROCESSING`, ordered by `scheduledAt` ascending. Query: `page`, `pageSize`, optional `senderId`.

### `GET /api/emails/sent`

Emails with status `SENT` or `FAILED`, ordered by `finalizedAt` descending. Query: `page`, `pageSize`, optional `status` (`sent` or `failed`), optional `senderId`.

Item shape for both:

```json
{
  "id": "0192...",
  "recipient": "ada@example.com",
  "subject": "Meeting follow-up",
  "preview": "Hi, just wanted to follow up on our meeting.",
  "status": "scheduled",
  "scheduledAt": "2026-10-06T10:30:00.000Z",
  "deferredUntil": null,
  "sentAt": null,
  "failedAt": null,
  "failureReason": null,
  "sender": { "id": "0192...", "email": "maud.kessler@ethereal.email", "displayName": "Oliver Brown" },
  "campaignId": "0192..."
}
```

`deferredUntil` is set on a scheduled email that the sender's hourly limit has pushed into a later window: the email is still `scheduled`, and this is when it will be sent instead of `scheduledAt`.

Statuses are lowercase in the API: `scheduled`, `processing`, `sent`, `failed`, `cancelled`.

### `GET /api/emails/counts`

```json
{ "success": true, "data": { "scheduled": 12, "sent": 785, "failed": 3 } }
```

### `GET /api/emails/:id`

The list item plus `bodyHtml` (sanitized), `messageId`, `previewUrl`, `attemptCount`, `failureCode`, `createdAt`, `updatedAt`. `404` if the email does not exist or belongs to another user.

## 8. Search

### `GET /api/search/emails`

Backed by Elasticsearch. Always filtered to the caller's emails; there is no parameter that changes that.

| Query | Meaning |
| --- | --- |
| `q` | Free text over recipient, subject, and body, at most 200 characters. Every word must be found, each in any of the three; the last word may be unfinished (`invo` finds `invoice`). An address is found whole, by any of its parts (`acme`, `acme.com`), or by the beginning of a part (`joh`). |
| `status` | One or more of `scheduled`, `processing`, `sent`, `failed`, comma-separated. |
| `senderId` | Filter by sender. |
| `from`, `to` | ISO 8601 bounds on `scheduledAt`, with an offset or `Z`, both inclusive. |
| `page`, `pageSize` | As above. `page × pageSize` may not exceed 10,000. |

At least one of `q`, `status`, `senderId`, `from`, `to` is required. Unknown parameters are ignored.

Response: `200` with the list item shape plus `highlights` per item, and pagination `meta`. With `q`, results are ordered by relevance (a match in the address counts most, then the subject, then the body), then newest planned first; without it, newest planned first.

```json
{
  "id": "0192...",
  "recipient": "john.smith@acme.com",
  "subject": "Meeting follow-up",
  "preview": "Hi, just following up on our meeting last week.",
  "status": "scheduled",
  "scheduledAt": "2026-11-01T10:00:00.000Z",
  "deferredUntil": null,
  "sentAt": null,
  "failedAt": null,
  "failureReason": null,
  "sender": { "id": "0192...", "email": "oliver@ethereal.email", "displayName": "Oliver" },
  "campaignId": "0192...",
  "highlights": {
    "subject": [
      { "text": "Meeting", "match": true },
      { "text": " follow-up", "match": false }
    ],
    "body": [
      [
        { "text": "Hi, just following up on our ", "match": false },
        { "text": "meeting", "match": true },
        { "text": " last week.", "match": false }
      ]
    ]
  }
}
```

`highlights.subject` is the whole subject cut into segments, present when something in it matched. `highlights.body` is up to two excerpts. The segments are plain text, never HTML: render each as text and style the ones with `match: true`. `highlights` is `{}` when there is no `q`.

Search is eventually consistent: a change shows here when its index job has run, normally within a second or two. The lists above come from PostgreSQL and are always current.

Errors: `422 VALIDATION_ERROR` (nothing to search for, an unknown status, a malformed date, `from` after `to`, or a page past the 10,000 limit); `503 SEARCH_UNAVAILABLE` with `Retry-After` when Elasticsearch cannot answer. The list endpoints above do not depend on Elasticsearch and keep working.

## 9. Slack

### `GET /api/slack/connect`

Creates a single-use state bound to the user (stored in Redis for 10 minutes) and redirects to Slack's authorization page. If Slack is not configured on the server it redirects to `FRONTEND_URL/?slack=error&reason=not_configured` instead.

### `GET /api/slack/callback` (public; authenticated by state)

Query: `code`, `state`, or `error`. Looks up the state to find the user, exchanges the code, stores the encrypted webhook and token, and redirects to `FRONTEND_URL/?slack=connected` or `?slack=error&reason=<code>`, where the code is one of `not_configured`, `invalid_state`, `user_mismatch`, `access_denied`, `exchange_failed`, `invalid_webhook`, `server_error` (see [SLACK.md](SLACK.md)). The state is the credential here because the callback may arrive on a different host from the one holding the session cookie (Slack requires an HTTPS redirect URL, which in local development is a tunnel).

### `GET /api/slack/status`

```json
{
  "success": true,
  "data": {
    "configured": true,
    "connected": true,
    "status": "active",
    "teamName": "Outbox Labs",
    "channelName": "#alerts",
    "connectedAt": "2026-10-06T09:00:00.000Z",
    "lastNotifiedAt": null,
    "lastError": null
  }
}
```

`{ "configured": true, "connected": false }` when there is no connection. `configured` is false when the server has no Slack credentials, in which case connecting is not possible and the dashboard should say so. `status` is `active`, `revoked` (Slack stopped accepting the webhook; reconnect), or `error`; `lastError` holds Slack's short error code. The answer comes from the stored connection only: Slack is not called, and no secret is ever included.

### `POST /api/slack/disconnect`

Revokes the token at Slack on a best-effort basis and deletes the stored connection. `204`. Idempotent.

### `POST /api/slack/test`

Sends a test message, which says that it is one, to the connected channel. No body. One try: the caller is waiting.

| Status | When | Body |
| --- | --- | --- |
| `200` | Slack accepted the message. | `{ "sent": true }` |
| `409 SLACK_NOT_CONNECTED` | No connection, a connection that Slack has revoked, one that can no longer be decrypted, or a server with no Slack credentials. The message says whether to connect or reconnect. | error envelope |
| `502 SLACK_ERROR` | Slack refused the message or could not be reached. If Slack said the webhook is gone, the connection becomes `revoked`. | error envelope |

The outcome is recorded on the connection (`lastNotifiedAt`, or `lastError` and `status`), so `GET /api/slack/status` shows it. Nothing from Slack's answer but its short error code is stored, and none of it is returned. Used for live verification and the demo.

## 10. Queue dashboard

### `GET /admin/queues`

Bull Board: a page, its static files, and its own JSON API under the same path. Not part of this JSON API, and not opened by a session.

| | |
| --- | --- |
| Credentials | HTTP Basic with `BULL_BOARD_USER` and `BULL_BOARD_PASSWORD`. |
| Not configured | `404` for every path under it, in every environment. |
| No or wrong credentials | `401` with `WWW-Authenticate: Basic realm="ReachInbox queues", charset="UTF-8"`. |
| Too many failures | `429 RATE_LIMITED` after 20 failed requests a minute from one address. |
| Writes (retry, pause, clean, ...) | Outside production, accepted only from the dashboard's own page; from any other origin `403 ORIGIN_NOT_ALLOWED`. In production `405 METHOD_NOT_ALLOWED`: the dashboard is read-only. |

See [QUEUE_DESIGN.md](QUEUE_DESIGN.md#11-bull-board).

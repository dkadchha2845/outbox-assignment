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

`VALIDATION_ERROR`, `UNAUTHENTICATED`, `NOT_FOUND`, `CONFLICT`, `IDEMPOTENCY_KEY_REUSED`, `PAYLOAD_TOO_LARGE`, `UNSUPPORTED_FILE_TYPE`, `INVALID_FILE`, `INVALID_RECIPIENTS`, `TOO_MANY_RECIPIENTS`, `RATE_LIMITED`, `ORIGIN_NOT_ALLOWED`, `OAUTH_STATE_MISMATCH`, `OAUTH_FAILED`, `SLACK_NOT_CONNECTED`, `SLACK_ERROR`, `SEARCH_UNAVAILABLE`, `QUEUE_UNAVAILABLE`, `SERVICE_UNAVAILABLE`, `INTERNAL_ERROR`.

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
| GET | `/ready` | `200` when PostgreSQL and Redis respond; `503` otherwise. Reports Elasticsearch status but does not fail on it. |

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

Creates a sender backed by a newly provisioned Ethereal account.

```json
{ "displayName": "Oliver (Sales)", "hourlyLimit": 100, "minDelayMs": 3000 }
```

`hourlyLimit` and `minDelayMs` are optional. `201` with the sender. `503 SERVICE_UNAVAILABLE` if Ethereal cannot be reached.

### `PATCH /api/senders/:id`

Updates `displayName`, `hourlyLimit`, `minDelayMs`, `isDefault`, or `isActive`. `200` with the sender.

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

Errors: `413 PAYLOAD_TOO_LARGE`, `415 UNSUPPORTED_FILE_TYPE`, `422 INVALID_FILE` (not UTF-8 text, empty, or no addresses found), `422 TOO_MANY_RECIPIENTS`.

## 6. Scheduling

### `POST /api/emails/schedule`

Header: `Idempotency-Key: <uuid>`. Optional; the server generates one if absent, in which case retries are not de-duplicated.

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
| `subject` | 1 to 200 characters after trimming. |
| `bodyHtml` | 1 character to 100 KB. Sanitized on the server. Must contain visible text. |
| `recipients` | 1 to `MAX_RECIPIENTS_PER_CAMPAIGN` addresses. Validated again on the server. Duplicates are removed and counted. Any invalid address fails the request. |
| `startAt` | ISO 8601 or `null` for now. No more than 60 seconds in the past, no more than one year ahead. |
| `delaySeconds` | Number, at least the sender's floor, at most 3600. |
| `hourlyLimit` | Integer, at least 1, at most the sender's ceiling. |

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

Idempotency: the same key with the same payload returns `200` with the original result and `"replayed": true`. The same key with a different payload returns `409 IDEMPOTENCY_KEY_REUSED`.

Other errors: `422 VALIDATION_ERROR`, `422 INVALID_RECIPIENTS` (with up to 50 offending values in `details`), `404 NOT_FOUND` (sender), `503 QUEUE_UNAVAILABLE`.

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

Statuses are lowercase in the API: `scheduled`, `processing`, `sent`, `failed`, `cancelled`.

### `GET /api/emails/counts`

```json
{ "success": true, "data": { "scheduled": 12, "sent": 785, "failed": 3 } }
```

### `GET /api/emails/:id`

The list item plus `bodyHtml` (sanitized), `messageId`, `previewUrl`, `attemptCount`, `failureCode`, `createdAt`, `updatedAt`. `404` if the email does not exist or belongs to another user.

## 8. Search

### `GET /api/search/emails`

Backed by Elasticsearch. Always filtered to the caller's emails.

| Query | Meaning |
| --- | --- |
| `q` | Free text over recipient, subject, and body. Optional if a filter is given. |
| `status` | One or more of `scheduled`, `processing`, `sent`, `failed`, comma-separated. |
| `senderId` | Filter by sender. |
| `from`, `to` | ISO 8601 bounds on `scheduledAt`. |
| `page`, `pageSize` | As above. `page × pageSize` may not exceed 10,000. |

Response: the list item shape plus `highlights` (`subject`, `body` fragments) per item, with pagination `meta`.

`503 SEARCH_UNAVAILABLE` when Elasticsearch cannot be reached. The list endpoints above do not depend on Elasticsearch and keep working.

## 9. Slack

### `GET /api/slack/connect`

Creates a single-use state bound to the user (stored in Redis for 10 minutes) and redirects to Slack's authorization page.

### `GET /api/slack/callback` (public; authenticated by state)

Query: `code`, `state`, or `error`. Looks up the state to find the user, exchanges the code, stores the encrypted webhook and token, and redirects to `FRONTEND_URL/?slack=connected` or `?slack=error&reason=<code>`. The state is the credential here because the callback may arrive on a different host from the one holding the session cookie (Slack requires an HTTPS redirect URL, which in local development is a tunnel).

### `GET /api/slack/status`

```json
{
  "success": true,
  "data": {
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

`{ "connected": false }` when there is no connection. `status` is `active`, `revoked`, or `error`.

### `POST /api/slack/disconnect`

Revokes the token at Slack on a best-effort basis and deletes the stored connection. `204`. Idempotent.

### `POST /api/slack/test`

Sends a test message to the connected channel. `200` on success, `409 SLACK_NOT_CONNECTED` when there is no active connection, or `502 SLACK_ERROR` when Slack rejects the message. Used for live verification and the demo.

## 10. Queue dashboard

### `GET /admin/queues`

Bull Board. HTTP Basic authentication with `BULL_BOARD_USER` and `BULL_BOARD_PASSWORD`. Not part of the JSON API.

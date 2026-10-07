# Slack Integration

Status: backend verified against Slack itself on 2026-10-07 (connect, test message, alert); the dashboard's part (section 11) is built and verified against a local stand-in · 2026-10-08

## 1. What it does

A user connects a Slack workspace and channel through Slack's OAuth v2 flow. When one of their senders reaches its hourly limit, the backend posts a message to that channel. Connecting, disconnecting, and reconnecting take effect immediately, with no restart.

## 2. Approach

| Option | Verdict |
| --- | --- |
| **OAuth v2 with the `incoming-webhook` scope** | Chosen. Slack's own consent screen includes a channel picker, the result is a webhook bound to that one channel (public or private), and the app holds the least privilege possible. The brief names "token/webhook" explicitly. |
| OAuth v2 with `chat:write` and `chat.postMessage` | More capable, but needs a channel picker of our own, extra scopes to list channels, and the bot must be invited to private channels. |
| A webhook URL pasted into a settings field | Not an OAuth flow. The brief requires one. |

Both Slack calls (`oauth.v2.access` and the webhook POST) are made with `fetch` through a small typed client. The base URL is configurable so tests can point it at a local stub.

## 3. Connect flow

```
Browser                    API                                   Slack
  │ GET /api/slack/connect  │                                      │
  │────────────────────────▶│ state ← 32 random bytes              │
  │                         │ Redis: slack:state:{state} → userId, 10 min
  │◀─── 302 slack.com/oauth/v2/authorize?scope=incoming-webhook&state=... 
  │──────────────────────────────────────────────────────────────▶ user picks a channel, approves
  │◀─── 302 SLACK_REDIRECT_URI?code&state ─────────────────────────│
  │────────────────────────▶│ GETDEL slack:state:{state} → userId  (single use)
  │                         │ POST oauth.v2.access ───────────────▶
  │                         │◀── access_token, team, incoming_webhook { url, channel, channel_id }
  │                         │ check url host is hooks.slack.com
  │                         │ encrypt url and token; upsert SlackConnection
  │◀─── 302 FRONTEND_URL/?slack=connected
```

The state value is what ties the callback to a user. It is random, single-use, expires in ten minutes, and maps to the user who started the flow, so a forged or replayed callback cannot attach a workspace to someone else's account. The callback does not depend on the session cookie, because Slack requires an HTTPS redirect URL and in local development that is a tunnel hostname the cookie is not sent to. If a session cookie is present, it must match the state's user.

If the user cancels on Slack's screen, the callback carries `error=access_denied` and the UI shows a neutral "Slack was not connected" message.

The callback always answers with a redirect to the dashboard, to a fixed address: `/?slack=connected`, or `/?slack=error&reason=<code>`. Nothing from the request is reflected into it.

| Reason | Meaning |
| --- | --- |
| `not_configured` | Slack credentials are not set on the server. |
| `invalid_state` | The state is missing, was never issued, has expired, or was already used. These are deliberately not told apart. |
| `user_mismatch` | The browser is signed in as someone other than the user who started the flow. |
| `access_denied` | The user declined on Slack's screen. |
| `exchange_failed` | Slack refused the code, could not be reached, or answered without a webhook. |
| `invalid_webhook` | The webhook address Slack returned is not on Slack's webhook host. |
| `server_error` | Something of ours failed. The cause is in the log. |

The state is checked first, and nothing else in the request is believed until it has been: a callback that claims the user cancelled, without a valid state, is an invalid state. The client secret is sent to `oauth.v2.access` in an `Authorization: Basic` header, not in the body.

## 4. Storage

Stored in `SlackConnection`, one row per user: team ID and name, channel ID and name, scope, status, and two secrets.

Both secrets, the webhook URL and the access token, are encrypted with AES-256-GCM before they reach the database. The key is `ENCRYPTION_KEY` (32 random bytes, base64), validated at startup. Each value is stored as `v1:<iv>:<tag>:<ciphertext>` with a fresh random IV; the `v1` prefix names the key version so the key can be rotated. The row ID and the field name are bound in as additional authenticated data (`slack:<rowId>:webhook-url`, `slack:<rowId>:access-token`), so a ciphertext copied to another user's row, or into the other column, will not decrypt. Tests do exactly that and expect a failure.

Only one repository method, `readSecrets`, returns them. Every other method returns a connection with no secret in it, so code that only shows status cannot leak one.

The webhook address is checked twice: when Slack returns it, before it is encrypted, and again at the moment of posting, after it is decrypted. It must be on `https://hooks.slack.com` exactly (compared as a parsed origin, so a look-alike host, another port, or Slack's name used as a URL username does not pass).

Secrets are decrypted only at the moment of the HTTP call, never logged, and never returned by any endpoint.

Trade-off: a single application-held key protects against a database dump or backup leak, not against a compromise of the running application, which necessarily holds the key. A managed key service would be the next step and is out of scope.

## 5. Sending the alert

Trigger: the rate limiter reports that a sender has just reached its limit for a window ([RATE_LIMITING.md](RATE_LIMITING.md#11-slack-alert-trigger)). The email worker then adds one job to the `notifications` queue and continues with the email. It does not call Slack itself.

The email worker's part is one call, `alerts.limitReached(...)`, with a two-second limit on it. If the job cannot be added (Redis slow, queue unavailable), that is logged as `SLACK_ALERT_FAILED` with reason `could_not_enqueue` and the email is sent regardless.

The job carries identifiers only: user, sender, the email that reached the limit, the window, and the limit. The notifications worker (`createNotificationProcessor`, in the same process as the email worker, on its own queue) then:

1. Counts that sender's emails that are still `SCHEDULED`, were planned for before the window ends, and are not among the emails the limiter released in this window (`ReleaseLog.releasedIn`, a set kept by the limiter script). This is the "deferred" number: emails that wanted this window and will go in a later one. The last condition is what makes it exact with several workers: a released email stays `SCHEDULED` until its worker claims it.
2. Opens a `RateLimitEvent` for `(senderId, windowStart)` holding that count. If one is already there, section 6 says what happens. A job that is run again uses the count on the record, so a retry reports what was true when the limit was reached.
3. Loads the user's Slack connection. If there is none, or it is not `ACTIVE`, or this server has no Slack credentials, records `SKIPPED_NOT_CONNECTED` and ends. This is a normal outcome, logged at `info`.
4. Decrypts the webhook URL and posts the message.
5. Records `SENT` and `lastNotifiedAt`, or the failure (section 7).

Because the connection is read from the database on every alert and never cached, a user who connects Slack at 10:05 gets the alert for a limit reached at 10:06 without anything being restarted, and a user who disconnects gets no more.

Message:

```
ReachInbox alert: hourly sending limit reached

Sender:          maud.kessler@ethereal.email
Hourly limit:    200
Window:          10:00–11:00 UTC
Emails deferred: 57

Sending resumes automatically at 11:00 UTC. No emails were dropped.
```

Sent as Block Kit (a header, a section with the four fields, a context line) with the text above as the plain-text fallback, which is what notifications and screen readers show. Times are UTC. A window that crosses midnight is written with its dates. The sender's address is the only text in the message that a user controls, and Slack's three control characters (`&`, `<`, `>`) are escaped in it. The message is built in `rateLimitAlertMessage` (`src/modules/slack/alert.ts`).

`POST /api/slack/test` posts a different, one-line message that says it is a test (`testMessage`). It makes one try and answers at once: `200`, `409 SLACK_NOT_CONNECTED`, or `502 SLACK_ERROR`. It records the outcome on the connection the same way an alert does.

## 6. De-duplication

One alert per sender per window, enforced three times over. Each layer is enough by itself, and each has a test in which the other two are taken away.

| Layer | Mechanism | What it survives |
| --- | --- | --- |
| Redis | `HSETNX rl:{senderId}:win:{windowStart} alerted 1` inside the limiter script: only one caller is told `limitReached`. | Any number of workers reaching the limit together. |
| Queue | Job ID `rl-alert-{senderId}-{windowStart}`: a second add is not a second job. Finished jobs are kept for a week, far longer than a window. | The limiter's mark being lost (Redis restarted without its data), so that several workers are told. |
| Database | Unique `(senderId, windowStart)` on `RateLimitEvent`. | The queue being emptied, or a job added under another ID. |

What the database layer does with a record that is already there:

| The record is | The job is | Then |
| --- | --- | --- |
| `SENT`, `FAILED`, or `SKIPPED_NOT_CONNECTED` | any | Stop: `already_handled`. This is also what stops a job that is run a second time after it had finished its work but before the queue heard. |
| `PENDING` | running for the first time | Stop: another job for this window made the record and is posting now. |
| `PENDING` | running again (`attemptsStarted > 1`) | Carry on: it is this job's own record, from a run that did not finish. |

The middle row is what makes the layer hold under a race, and not only one after another: ten different jobs for one window, taken at the same moment by three processes, post once.

## 7. Failure handling

The Slack client turns every answer into one of four outcomes (`WebhookOutcome`), and the worker acts on the outcome, never on a status code:

| Situation | Outcome | Behavior |
| --- | --- | --- |
| Slack not connected, or connection not active | none | Event recorded as `SKIPPED_NOT_CONNECTED`. No call to Slack. |
| `200` | `sent` | Event `SENT`; `lastNotifiedAt` set and `lastError` cleared on the connection. |
| `429` with `Retry-After` | `retry` | The job is moved to delayed for that long (at most five minutes at a time, at most five times). This uses up no attempt. |
| `5xx`, timeout (10 s), network failure, `429` without `Retry-After` | `retry` | BullMQ retries with exponential backoff from 10 s: three attempts in all, over about half a minute. After the last, the event is `FAILED` and the reason is put on the connection, which stays `ACTIVE`. |
| Webhook gone: `403`, `404`, `410`, or a body such as `no_service`, `channel_is_archived`, `action_prohibited` | `revoked` | The connection is marked `REVOKED` with the reason; event `FAILED`. No retry, and later alerts are skipped without a call. The status endpoint reports `revoked` so the UI can show "Reconnect Slack". |
| Slack refuses the message itself (`400 invalid_payload`) | `rejected` | Event `FAILED`; the reason is put on the connection, which stays `ACTIVE`. No retry: the same message would be refused again. |
| The stored webhook URL cannot be decrypted | none | Event `FAILED` with `stored_webhook_unreadable`. No call. |
| The alert job cannot be added | none | Logged. The email is sent. |
| Any of the above | | Email jobs are on a different queue, are never retried or delayed because of Slack, and are never failed by it. |

What is recorded as the reason is Slack's own short error code when the answer is one (`no_service`), and otherwise `http_<status>`. Text from Slack that is not a plain code is not stored, logged, or returned.

**At-least-once.** If the process dies after Slack accepted the message and before `SENT` is written, the job is retried and finds its own `PENDING` event, so the message is posted a second time. That is the same gap that exists for SMTP (QUEUE_DESIGN.md, section 8), with the opposite choice made: a repeated alert in a channel is harmless and a lost one is not, so an alert is retried where an email would not be.

## 8. Disconnect and reconnect

- Disconnect calls Slack's `auth.revoke` with the stored token on a best-effort basis, with a five-second limit, then deletes the row. If Slack refuses, does not answer, or the stored token can no longer be decrypted, the row is still deleted and the failure is logged (`SLACK_REVOKE_FAILED`, with Slack's short error code and never the token). It answers `204` whether or not there was a connection. It works on a server that no longer has Slack credentials, without the revoke.
- Reconnect is the connect flow again; the row is upserted, so a new channel choice replaces the old one.

## 9. Slack app setup (for the README)

1. Create an app at api.slack.com/apps, "From scratch".
2. OAuth & Permissions → Redirect URLs: add your HTTPS callback URL.
3. Scopes → Bot Token Scopes: `incoming-webhook`.
4. Copy the client ID and secret into `.env` as `SLACK_CLIENT_ID` and `SLACK_CLIENT_SECRET`, and set `SLACK_REDIRECT_URI`.

Slack requires redirect URLs to use HTTPS. Confirmed in Slack's documentation on 2026-10-07 ("Installing via OAuth authorization code flow": "The `redirect_uri` must use HTTPS. ... A Redirect URL must also use HTTPS"). For local development that means a tunnel to port 4000 (for example `cloudflared tunnel --url http://localhost:4000`, or ngrok for an address that does not change), or a locally trusted certificate. `SLACK_REDIRECT_URI` is then `https://<tunnel-host>/api/slack/callback`, and the same address goes under Redirect URLs in the Slack app.

## 10. Tests and verification

- Automated: the real client code runs against a local HTTP stub standing in for Slack. Covered: state mismatch, expired state, reused state, user cancel, non-Slack webhook host, successful connect, alert when connected (AT-8a), no call when disconnected (AT-8c), connecting and disconnecting between two windows, Slack down, 429 with retry, revoked webhook marking the connection, the test message, and exactly one alert per window from three worker processes. These prove the request shapes and the control flow. They do not prove that Slack accepts them. A contract test (`test/unit/slack/dashboard-contract.test.ts`) keeps three lists the same: the reasons the API can redirect with, the sentences the dashboard has for them, and the table in section 3. The dashboard's side has its own tests (section 11).
- Live (2026-10-07): a real workspace was connected through the OAuth flow over a tunnel, `POST /api/slack/test` was called, and a real rate-limit alert was triggered by real sends (AT-8b). Slack answered `200` to both posts. Recorded in [QA_CHECKLIST.md](QA_CHECKLIST.md). Disconnect and reconnect have not been exercised against the real Slack, only against the stub.

## 11. In the dashboard

The sidebar has an "INTEGRATIONS" section under "CORE" with one row, Slack (`frontend/src/components/layout/SlackSection.tsx`). What it shows comes from `GET /api/slack/status` and nothing else.

| The server says | The section shows |
| --- | --- |
| Not answered yet | The row, and nothing to press. |
| Could not be asked | "Could not check the Slack connection." and a retry. Not "Connect": there may be a connection. |
| `configured: false`, not connected | "Slack is not set up on this server, so it cannot be connected." No control. |
| Not connected | "Connect", a link to `GET /api/slack/connect`. |
| Connected, `active` | "Connected"; workspace and channel; when Slack last took a message, or that none was sent; Slack's code if the last one failed; "Send test message"; "Disconnect". |
| Connected, not `active` | "Slack no longer accepts messages for #channel in Workspace." and "Reconnect", the same link; "Disconnect". No test: the API would refuse it. |

Coming back from Slack, the API's redirect lands on `/?slack=connected` or `/?slack=error&reason=<code>`. `/` hands those two parameters to the Scheduled view; the section reads them once and replaces the address without them (D-60). A connection is announced in a toast only after the status has been fetched again and agrees. A failure is shown in the section, in one of seven sentences chosen by the reason code, until dismissed. Nothing from the address is ever displayed.

"Send test message" makes one `POST /api/slack/test` per press and shows the API's answer in place. "Disconnect" asks first, then makes one `POST /api/slack/disconnect`; if that fails the dialog stays open and says so.

Verified in a browser on 2026-10-08 with the real API and a local stand-in for Slack that serves a consent page: connect, cancel, test message accepted, test message refused, a webhook that is gone (the section turned to "Reconnect"), reconnect, and disconnect. Against the real Slack, "Connect" was followed as far as `slack.com`'s workspace sign-in page with the real app's client ID. The rest has not been repeated against the real Slack from the dashboard.


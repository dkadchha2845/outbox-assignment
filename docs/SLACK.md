# Slack Integration

Status: the connect flow (sections 3, 4, 9) is built and tested against a local stand-in for Slack; not yet verified against Slack itself · 2026-10-07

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

The notification worker:

1. Inserts a `RateLimitEvent` for `(senderId, windowStart)`. If the row already exists, the alert was already handled and the job ends.
2. Counts that sender's emails still scheduled before the window ends. This is the "deferred" number.
3. Loads the user's Slack connection. If there is none, or it is not active, records `SKIPPED_NOT_CONNECTED` and ends.
4. Decrypts the webhook URL and posts the message.
5. Records `SENT` and `lastNotifiedAt`, or the failure.

Because the connection is read from the database on every alert, a user who connects Slack at 10:05 gets the alert for a limit reached at 10:06 without anything being restarted.

Message:

```
ReachInbox alert: hourly sending limit reached

Sender:          maud.kessler@ethereal.email
Hourly limit:    200
Window:          10:00–11:00 UTC
Emails deferred: 57

Sending resumes automatically at 11:00 UTC. No emails were dropped.
```

Sent as Block Kit with a plain-text fallback.

## 6. De-duplication

One alert per sender per window, enforced three times over:

| Layer | Mechanism |
| --- | --- |
| Redis | `SET rl:{senderId}:alert:{windowStart} NX` inside the limiter script: only one caller sees `limitReached`. |
| Queue | Job ID `rl-alert-{senderId}-{windowStart}`: a second add is ignored. |
| Database | Unique `(senderId, windowStart)` on `RateLimitEvent`: a second insert fails and the worker stops. |

## 7. Failure handling

| Situation | Behavior |
| --- | --- |
| Slack not connected | Event recorded as skipped. Nothing is sent. Emails unaffected. |
| Slack returns 429 | Retry after the `Retry-After` interval. |
| Slack returns 5xx, or the network fails | Retry with backoff, three attempts, then record `FAILED`. |
| Webhook revoked, app uninstalled, channel archived or deleted (`404 no_service`, `410`, `403`) | Mark the connection `REVOKED` with the reason. No further retries. The UI shows "Reconnect Slack". |
| Any of the above | Email jobs are on a different queue and are never affected. |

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

- Automated: the real client code runs against a local HTTP stub standing in for Slack. Covered: state mismatch, expired state, reused state, user cancel, non-Slack webhook host, successful connect, alert when connected, no call when disconnected, 429 with retry, revoked webhook marking the connection, and exactly one alert for a window reached from several workers. These prove the request shapes and the control flow. They do not prove that Slack accepts them.
- Live: a real workspace is connected, `POST /api/slack/test` is called, and a real rate-limit alert is triggered. This is done by hand, recorded in [QA_CHECKLIST.md](QA_CHECKLIST.md), and is the only basis on which the integration will be reported as working.

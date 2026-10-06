# Demo Script

Status: outline; finalized in Phase 24 once the application exists · 2026-10-06

Target length: five minutes or less.

## Before recording

- `docker compose up -d`; PostgreSQL, Redis, and Elasticsearch healthy.
- API, one worker, and the frontend running, each in its own visible terminal.
- `.env` for the demo: `RATE_LIMIT_WINDOW_MS=60000` so a window rollover happens on camera, `MIN_SEND_DELAY_MS=2000`, `MAIL_TRANSPORT=smtp`.
- Slack app installed to a test workspace, with the alert channel open in a window.
- Bull Board open in a tab and already authenticated.
- Two files ready: `leads-small.csv` (6 addresses, including one invalid and one duplicate) and `leads-1000.csv`.
- Signed out of the application.

State the shortened window out loud during the demo. It is a configuration value; production uses one hour.

## Timeline

| Time | Show | Say |
| --- | --- | --- |
| 0:00 | Login screen → "Login with Google" → dashboard with name, email, avatar | Real Google OAuth; server-side session. |
| 0:20 | Scheduled and Sent views; empty state on a fresh account | Lists are served from PostgreSQL, paginated on the server. |
| 0:35 | Compose: pick a sender, subject, body | Each sender is its own Ethereal mailbox with its own limits. |
| 0:55 | Upload `leads-small.csv`; counts for valid, invalid, duplicate | Parsed and validated on the server. |
| 1:10 | Set start one minute ahead, delay 2 s, hourly limit 3 → confirmation summary → schedule | One request; rows in a transaction, then BullMQ delayed jobs with deterministic IDs. |
| 1:30 | Scheduled view shows the emails; Bull Board shows them under Delayed | Job IDs are `email-{id}`. |
| 1:45 | **Restart:** stop the API and the worker with Ctrl-C. Show Bull Board is down. Start both again. | Nothing is rebuilt on startup; the delayed set is in Redis with AOF. |
| 2:15 | The start time arrives: worker logs `EMAIL_SENT` three times, two seconds apart | Each send reserved its slot through one atomic Redis script. |
| 2:35 | The third send triggers the Slack alert; show the message arriving | Real Slack call; one per sender per window. |
| 2:50 | Worker logs `EMAIL_RESCHEDULED` for the rest; Scheduled view shows them deferred to the next window | Deferred, not dropped. |
| 3:05 | Sent view: three sent; open one, follow the Ethereal preview link | Real SMTP; message ID stored. |
| 3:20 | Search for a recipient, then a word from the subject | Elasticsearch, filtered to this user. |
| 3:35 | Window rolls over: remaining emails send | Order preserved. |
| 3:50 | **Load:** start two more workers. Schedule `leads-1000.csv` with the stream transport profile. Bull Board delayed count falling at a steady pace | Three processes, no duplicates, limit held; results in the README. |
| 4:20 | Disconnect Slack, hit the limit again, show sending continues with no alert and no errors | Notifications are a separate queue. |
| 4:35 | README architecture diagram; the trade-offs section | At-most-once on an ambiguous SMTP result; fixed windows. |
| 4:55 | End | |

## If something goes wrong on camera

- Slack message does not arrive: show the `RateLimitEvent` row and the `notifications` job in Bull Board, then use `POST /api/slack/test`.
- Ethereal is slow: the worker log still shows the send; the preview link can be opened afterwards.
- Timing drifts: the restart segment only needs the start time to be after the restart completes. Schedule further ahead if unsure.

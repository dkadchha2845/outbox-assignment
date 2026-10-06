# Rate Limiting

Status: draft for review · Part of Task 0.5 · 2026-10-06

## 1. Requirements

1. A minimum delay between consecutive sends for a sender.
2. A maximum number of sends per hour for a sender.
3. Both must hold with any number of worker processes and any concurrency.
4. Reaching the hourly limit must delay emails into the next window with capacity. No email is dropped or failed.
5. Order is preserved as far as reasonably possible.
6. All limits come from configuration.
7. Reaching the hourly limit triggers one Slack alert per sender per window.

## 2. Options considered

| Option | Verdict |
| --- | --- |
| BullMQ's built-in `limiter` | Rejected. It limits the whole queue, not each sender. Per-group limits are a BullMQ Pro feature. |
| In-memory counters or `lastSentAt` in the worker | Rejected. Wrong as soon as there are two processes. |
| Check-and-retry: each job asks "may I send now?" and retries shortly if not | Rejected. With 1,000 jobs due together, all wake, one wins, 999 retry, and so on: quadratic churn and no ordering. |
| **Slot reservation in a Redis Lua script** | Chosen. Each job is handed its own send time in one atomic step, waits for it once in BullMQ's delayed set, and sends. |

## 3. Effective limits

Three sources, combined per email at send time:

```
effectiveHourlyLimit = min(MAX_EMAILS_PER_HOUR_PER_SENDER, sender.hourlyLimit, campaign.hourlyLimit)
effectiveGapMs       = max(MIN_SEND_DELAY_MS,              sender.minDelayMs,  campaign.delayMs)
```

The environment values are the system ceiling and floor. The values typed into the compose form belong to the campaign and can only make sending slower, never faster than the system allows. A compose value outside the allowed range is rejected with a validation error that states the bound.

Counters are per sender, not per campaign. If two campaigns share a sender, they share its hourly budget, because the provider's limit is on the mailbox. A campaign with a limit of 50 sends only while the sender has sent fewer than 50 in the current window.

Window length is `RATE_LIMIT_WINDOW_MS`, default 3,600,000. It is configurable so that tests can use windows of a few seconds and so the demo can show a rollover inside a minute. Windows are fixed and aligned: `windowStart = now − (now mod windowMs)`.

## 4. Two layers

**Planning, in the API.** Email `i` of a campaign gets `scheduledAt = startAt + i × campaign.delayMs`. This is a pure function. It gives jobs a natural order and spacing.

**Enforcement, in the worker.** Planning alone is not enough: two campaigns may overlap, a restart may leave a backlog all due at once, and retries shift times. So every send passes through the Redis limiter below, which is the actual guarantee. The planner deliberately does not apply the hourly limit; the limiter does, at run time, which is also the moment the Slack alert should fire.

## 5. Redis keys

All keys for a sender share a hash tag so they live in one cluster slot.

| Key | Value | Expiry |
| --- | --- | --- |
| `rl:{senderId}:next` | Earliest time the next new reservation may take | a few windows |
| `rl:{senderId}:win:{windowStart}` | Reservations made in that window | two windows after it ends |
| `rl:{senderId}:sent:{windowStart}` | Sends actually released in that window | two windows after it ends |
| `rl:{senderId}:last` | Start time of the last released send | a few windows |
| `rl:{senderId}:res:{emailId}:{attempt}` | The slot reserved for this attempt of this email | until shortly after the slot |
| `rl:{senderId}:alert:{windowStart}` | Marker that the alert for this window was raised | two windows after it ends |

## 6. Algorithm

One Lua script, `acquire`, executed atomically by Redis. Time comes from Redis (`TIME`), so every worker uses the same clock regardless of host clock differences.

```
acquire(sender, email, attempt, limit, gap, windowMs):
  now  ← Redis time in ms
  slot ← GET res

  -- A reservation is void if the job arrives more than one gap late, or in a later window.
  if slot and (now − slot > gap + GRACE  or  window(slot) ≠ window(max(now, slot))):
      if window(slot) = window(now): DECR win[window(slot)]     -- give the unused slot back
      slot ← nil

  if not slot:                                                   -- make a reservation
      slot ← max(now, GET next)
      while GET win[window(slot)] ≥ limit:                       -- window full: roll to the next one
          slot ← window(slot) + windowMs
      INCR win[window(slot)]
      SET  next ← slot + gap
      SET  res  ← slot

  if slot > now:
      return WAIT(until = slot, deferredByLimit = rolled past a full window)

  -- The slot is due. Enforce the gap against the last real send, then release.
  start ← max(now, GET last + gap)
  if window(start) ≠ window(slot): void the reservation and run the reservation step again
  if start − now > INLINE_WAIT_MAX: SET res ← start; return WAIT(until = start)
  SET last ← start
  DEL res
  count ← INCR sent[window(start)]
  limitReached ← (count = limit) and SET alert[window(start)] NX succeeded
  return GO(startInMs = start − now, limitReached)
```

What the worker does with the result:

- `WAIT(until)`: `job.moveToDelayed(until)`. The job leaves the worker and sits in Redis until its slot. If the wait was caused by a full window, the worker also writes `deferredUntil` on the row and logs `EMAIL_RESCHEDULED`.
- `GO(startInMs)`: pause for `startInMs` (bounded by `INLINE_WAIT_MAX`, under one second; usually zero), claim the row, send.
- `limitReached`: enqueue the Slack alert job for that sender and window.

The short pause on `GO` is the one in-process wait in the system. It exists so that the gap is exact instead of approximate: a job's slot may be due a few milliseconds before the previous send's gap has fully elapsed. It is bounded, it happens after the durable reservation, and losing it in a crash loses nothing. The schedule itself never depends on it.

## 7. Worked examples

**Three workers, gap 2 s, three jobs due at 10:00:00.** The script runs three times, one after another, because Redis is single-threaded:

| Call | `next` before | Slot | Result |
| --- | --- | --- | --- |
| Worker A | — | 10:00:00 | GO |
| Worker B | 10:00:02 | 10:00:02 | WAIT until 10:00:02 |
| Worker C | 10:00:04 | 10:00:04 | WAIT until 10:00:04 |

No two workers can receive the same slot.

**Limit 3 per hour, six emails planned from 10:00:00 at 2 s apart.**

| Email | Planned | Slot given | Sent |
| --- | --- | --- | --- |
| 1 | 10:00:00 | 10:00:00 | 10:00:00 |
| 2 | 10:00:02 | 10:00:02 | 10:00:02 |
| 3 | 10:00:04 | 10:00:04 | 10:00:04, third send: Slack alert |
| 4 | 10:00:06 | 11:00:00 | 11:00:00 |
| 5 | 10:00:08 | 11:00:02 | 11:00:02 |
| 6 | 10:00:10 | 11:00:04 | 11:00:04 |

Emails 4 to 6 each reach the worker once at their planned time, are told their slot, and wait for it in the delayed set. They keep their order because each reservation starts from `next`, which the previous reservation advanced.

**1,000 emails due at once, limit 200 per hour, gap 2 s.** Reservations are handed out in the order jobs reach the limiter: 200 slots in the current window at 2 s apart, then 200 from the start of each following window. The whole backlog is assigned in 1,000 script calls and each job is delayed exactly once. Five windows are used.

## 8. Guarantees

| Property | How |
| --- | --- |
| No two sends for a sender start less than `gap` apart, on Redis's clock | `last` is read and written inside the script. |
| No more than `limit` sends are released per window | `win` bounds reservations per window; a reservation that would be released in a different window is voided and remade. |
| No email is lost to rate limiting | The script only ever returns GO or WAIT. There is no reject path. |
| Reservations are idempotent | Keyed by email and attempt; a repeated call returns the same slot. |
| Safe under any concurrency | One script invocation is atomic; no decision is split across round trips. |
| Backlogs do not burst | Stale reservations are voided, so overdue jobs are re-slotted at the configured pace. |

Honest limits of these guarantees:

- They are measured at the moment a send is released to SMTP. Network and server latency after that point are outside the limiter's control, so the time the provider records can differ by the latency of the SMTP conversation.
- The hourly counter counts send attempts. An attempt that fails at SMTP still used a slot, on the reasoning that the provider probably counted it too.
- Fixed windows permit up to `2 × limit` sends in a span shorter than one window when that span straddles a boundary. The minimum gap bounds how tight that can get. A sliding window would remove it at the cost of a sorted set per sender and a less obvious "next available hour"; fixed windows match the brief's wording (`hour_window + sender`) and are easier to explain and verify.

## 9. Ordering

- Within a campaign, planned times are strictly increasing, so jobs become due in order.
- BullMQ promotes delayed jobs by due time and workers take them first-in, first-out.
- With total concurrency `C` across all workers, up to `C` jobs can reach the limiter at nearly the same moment, so under a backlog two emails within `C` positions of each other can swap. Outside a backlog, order is exact.
- A reservation voided for lateness goes to the back of the line. This only happens after an outage.

Strict global order would need a single consumer per sender, which gives up the concurrency the brief asks for. The bounded reordering above is the trade.

## 10. Failure behavior

- Redis unavailable: the limiter cannot answer, and BullMQ cannot run either. Nothing is sent. The limiter fails closed by construction.
- Worker dies after reserving and before sending: the retry gets the same reservation back if it is still current, or a fresh one if it went stale. At worst one slot goes unused.
- Limits changed while emails are queued: new reservations use the new values. Existing reservations keep their slots.

## 11. Slack alert trigger

The alert fires when the send that brings a window's released count up to the effective limit is released: the moment the hourly limit is reached. `SET ... NX` on the alert key inside the same script makes that decision once per sender per window, however many workers are running. The alert job's ID is also deterministic (`rl-alert-{senderId}-{windowStart}`), and `RateLimitEvent` has a unique `(senderId, windowStart)`, so the message is sent once even if Redis keys are lost. Details in [SLACK.md](SLACK.md).

## 12. Test plan

| Test | Method |
| --- | --- |
| Slots are unique and spaced | Call the script many times concurrently from several connections; assert all slots distinct and at least `gap` apart. |
| Window rollover | Window of 2 s, limit 2, five acquisitions; assert 2, 2, 1 across three windows. |
| Idempotent reservation | Call twice for the same email and attempt; assert the same slot and a count of 1. |
| Stale reservation | Reserve, wait past `gap + GRACE`, call again; assert a fresh slot and a corrected counter. |
| Alert once | Reach the limit from several concurrent callers; assert exactly one `limitReached`. |
| Multi-process | Three worker processes, stream transport; assert no duplicate sends, no window above the limit, spacing at least `gap`. |
| Restart backlog | Schedule, stop workers past the due time, start; assert sends are paced, not burst. |

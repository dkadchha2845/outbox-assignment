# Rate Limiting

Status: describes the limiter as built and measured (Phase 9) · 2026-10-07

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

All keys for a sender share a hash tag (`{senderId}`) so they live in one Redis Cluster slot.

| Key | Type | Holds | Expiry |
| --- | --- | --- | --- |
| `rl:{senderId}:win:{windowStart}` | hash | `reserved`: places handed out in that window, used or not. `sent`: sends released in it. `tail`: the latest place handed out, or send released, in it. `alerted`: set by the send that reached the limit. | two windows after the window ends |
| `rl:{senderId}:rel:{windowStart}` | set | The IDs of the emails released in that window. Read by the Slack alert to tell an email that is on its way from one that is held back (section 11). At most `limit` members. | two windows after the window ends |
| `rl:{senderId}:last` | string | When the last released send starts. | a gap and three windows later |
| `rl:{senderId}:res:{emailId}` | string | The place kept for an email that was told to wait: its time, and whether it was moved past a full window. | three windows after its time; deleted when used |

One hash per window keeps everything about a window together and expires together. A reservation is keyed by the email alone: it is idempotent while pending, so a job that asks twice (woken early, run twice, handed to another worker) gets the same place. Once a place has been used it is gone, and a later SMTP retry of the same email takes a new one, because the attempt that failed used the first (section 8).

## 6. Algorithm

One Lua script, `acquire` (`backend/src/modules/rate-limit/acquire.lua`), executed atomically by Redis. Time comes from Redis (`TIME`), so every worker uses the same clock regardless of host clock differences.

```
acquire(sender, email, limit, gap, windowMs):
  now  ← Redis time in ms
  slot ← the place kept for this email, if any

  repeat at most twice:
      if no slot:                                                  -- find a place
          from ← max(now, last + gap)
          w ← window(from)
          loop:
              from ← max(from, tail[w] + gap)                      -- a gap after the place before it
              if max(reserved[w], sent[w]) < limit and from is still inside w:
                  slot ← max(from, w);  reserved[w] += 1;  tail[w] ← slot;  keep the place
                  break
              w ← w + windowMs                                     -- full, or no time left in it

      if slot − now > INLINE_WAIT_MAX                              -- not yet time,
         or (the place was just handed out, is still ahead, and is
             behind a place whose email has not come back yet):    -- or its turn has not come
          return WAIT(for = slot − now, deferredByLimit = a full window was passed over)

      start ← max(now, slot, last + gap)                           -- when this send may really start
      w ← window(start)

      if start − now ≤ INLINE_WAIT_MAX:
          if sent[w] < limit:                                      -- THE two checks the limits rest on:
              sent[w] += 1;  last ← start;  tail[w] ← max(tail[w], start)   -- start ≥ last + gap, and sent[w] < limit
              forget the place
              limitReached ← (sent[w] ≥ limit) and nobody has said so for this window yet
              return GO(startIn = start − now, limitReached)
          -- else: the window filled up meanwhile; fall through and find another place

      else if this email is no more than gap + LATE_GRACE late, and start is in the same window:
          keep the place at `start` instead                        -- wait out the rest of the gap, in line
          return WAIT(for = start − now)

      give the place back (reserved −= 1);  slot ← none            -- find another place
```

Points worth stating:

- **The guarantee is two conditions at the moment of release.** A send is released only if it starts at least a gap after the previous one, and only if the window it starts in has, at that instant, released fewer than the limit. Everything else, the `reserved` count, `tail`, and the kept places, exists to give each waiting email its own time to come back, so that a thousand emails due together do not all retry together. If that bookkeeping were ever wrong, emails would wait longer than needed; the limits would still hold.
- **Each window has its own count of places and its own tail**, not one pointer for the sender. With a single "next free time", a campaign limited to 50 an hour that had used its 50 would push the pointer into the next hour, and a second campaign on the same sender, allowed 200, would be sent there too although the hour still had room for it. Per-window state lets each email take the earliest window that has room for its own limit.
- **A wait is a duration.** The script returns "wait this long", not "wait until this clock time", and the worker adds it to its own clock when it delays the job. A worker whose clock is ahead of Redis's would otherwise wake jobs early, be told to wait, and wake them early again.
- **`GO` can carry a short wait** (`startIn`, at most `INLINE_WAIT_MAX`, 500 ms). A job normally reaches the limiter a few milliseconds before or after its moment. Without this, those milliseconds would either be given away, breaking the gap, or cost a trip through the delayed set each time, each send a little later than the last, so that a long campaign drifts. With it, each send starts exactly one gap after the one before. It is the only wait inside a worker, it is bounded, it comes after the durable decision, and losing it in a crash loses nothing. The schedule never depends on it.
- **A new arrival waits its turn.** `GO` with a short wait is for an email whose own moment has come. An email that has just been given a place behind another that is still on its way is told to WAIT even if that place is only a fraction of a second off. Releasing it at once would fix the sender's next send for a time after the earlier email's place, before the earlier email had come back, and the two would go out of order. Found by measuring order (section 9): before this rule, emails in an ordinary run with three workers ended up as many as five places off.
- **Running late.** An email that reaches its place a little late is simply released, provided a gap has passed since the last send. If the previous send was itself late, so that less than a gap has passed, the email waits out the remainder and keeps its position. An email that is long overdue (more than a gap plus one second, which in practice means the workers were down) is given a fresh place instead: after an outage hundreds of emails are overdue at once, and telling them all "one gap from now" would bring them all back at the same moment, release one, and repeat.

The search for a window looks at most 500 windows ahead. An email beyond that is told to come back at that edge without a place being kept. With the default settings this cannot happen (10,000 recipients at 200 an hour is 50 windows); it bounds the script's running time for extreme settings such as one email an hour.

What the worker does with the result:

- `WAIT`: `job.moveToDelayed(now + waitMs)`. The job leaves the worker and sits in Redis until its time. If the wait was caused by a full window, the worker also writes `deferredUntil` on the row (`markDeferred`: the status stays `SCHEDULED`, and nothing is written if the row already says so) and logs `EMAIL_RESCHEDULED`. A wait that is only pacing is logged as `EMAIL_RATE_LIMITED` and leaves the row alone. If writing the note fails, the job is still delayed: the move is the delayed job and the place kept in Redis, and the note on the row is for people.
- `GO`: pause for `startIn` (usually zero), claim the row, send. Each release is logged (`EMAIL_SEND_RELEASED`) with its time and window on Redis's clock.
- `limitReached`: logged as `SENDER_LIMIT_REACHED`; from Phase 10 it also enqueues the Slack alert job for that sender and window.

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
| No two sends for a sender start less than `gap` apart, on Redis's clock | `last` is read and written inside the script; a send is released only for a start time at least `gap` after it. |
| No more than `limit` sends are released per window | The window's `sent` count is checked and incremented inside the script, at release, for the window the send starts in. |
| No email is lost to rate limiting | The script only ever returns GO or WAIT. There is no reject path. |
| A pending reservation is idempotent | Keyed by email; a repeated call returns the same place and takes no second one. |
| Safe under any concurrency | One script invocation is atomic; no decision is split across round trips. |
| Backlogs do not burst, and do not stampede | The gap is enforced at release, so overdue emails are released one gap apart; long-overdue ones are each given a new time of their own. |

Honest limits of these guarantees:

- They are measured at the moment a send is released to SMTP. Network and server latency after that point are outside the limiter's control, so the time the provider records can differ by the latency of the SMTP conversation.
- The hourly counter counts send attempts. An attempt that fails at SMTP still used a slot, on the reasoning that the provider probably counted it too.
- Fixed windows permit up to `2 × limit` sends in a span shorter than one window when that span straddles a boundary. The minimum gap bounds how tight that can get. A sliding window would remove it at the cost of a sorted set per sender and a less obvious "next available hour"; fixed windows match the brief's wording (`hour_window + sender`) and are easier to explain and verify.

## 9. Ordering

What makes order hold:

- Within a campaign, planned times are strictly increasing, so jobs become due in order.
- BullMQ promotes delayed jobs by due time and workers take them first-in, first-out.
- The limiter hands out places in the order emails ask, a gap apart, and releases an email only when its own place has come, never ahead of one still waiting (section 6).

What was measured (`backend/test/integration/worker/order-preservation.test.ts`; "displacement" is how many positions an email's place in the send order differs from its place in the schedule; eight runs of each on a development laptop, 2026-10-07):

| Setup | Emails | Largest displacement seen |
| --- | --- | --- |
| One worker, one email at a time, backlog (all overdue), across two window rollovers | 24 | **0** in 8 of 8 runs |
| One worker, one email at a time, normal running (each due a gap after the last), across rollovers | 14 | **0** in 8 of 8 |
| Three workers × 5 slots, normal running, across rollovers | 24 | **0** in 8 of 8 |
| Three workers × 5 slots, backlog, across rollovers | 60 | **5 to 15**; 12 to 20 of the 60 emails out of place |
| One worker, one email at a time, backlog, **zero gap** | 18 | **0 to 4** (window allowance: 6) |

What that means:

- **Order is exact** whenever emails become due one at a time, which is the normal case: the planner spaces a campaign by its delay. This holds with any number of workers and across moves to later windows.
- **A backlog with several sending slots is reordered by about the number of slots.** When many emails are overdue at once (after an outage, or a campaign scheduled for "now" with no delay), all free slots take an email each, and which of those reaches the limiter first is a race. With 15 slots the worst seen was 15 places. The disorder is at the front of the backlog; once the first batch is through, slots free up one at a time and the rest follow in order. This is typical, not a hard bound: an email held up inside its worker can be overtaken by more. The test asserts at most twice the number of slots.
- **With a gap of zero, order within a window is not kept.** Emails moved to the next window are all given the same instant, and which the queue wakes first comes down to a millisecond of rounding. They do stay in window order: none is sent in an earlier window than an email scheduled before it. A gap of zero is only possible if `MIN_SEND_DELAY_MS` is set to 0 and the campaign asks for no delay.
- **Two neighbours can swap** if one is held up inside its worker for longer than the gap between them. With the default two-second minimum that takes a two-second stall.
- **A long-overdue email goes to the back of its window's line** when it has to be given a new place (section 6). This only happens after an outage.

Strict global order would need a single consumer per sender, which gives up the concurrency the brief asks for. The bounded reordering of a backlog is the trade; for strict order a deployment can run one worker with `WORKER_CONCURRENCY=1`, which the first two rows show is exact.

## 10. Failure behavior

- Redis unavailable: the limiter cannot answer, and BullMQ cannot run either. Nothing is sent. The limiter fails closed by construction: the worker sends only on an explicit GO, and if asking fails for any reason the job is postponed, not sent and not failed.
- Worker dies while its email waits for a place: the next worker to ask gets the same place. Worker dies after being told GO and before sending: that place was used and is not given back; the email takes a new one. At worst one slot goes unused, which errs toward sending less.
- Limits changed while emails are queued: new reservations use the new values. Existing reservations keep their slots.

## 11. Slack alert trigger

The alert fires when the send that brings a window's released count up to the effective limit is released: the moment the hourly limit is reached. `HSETNX ... alerted` on the window's hash inside the same script makes that decision once per sender per window, however many workers are running, and whatever mix of limits the sender's campaigns have. The alert job's ID is also deterministic (`rl-alert-{senderId}-{windowStart}`), and `RateLimitEvent` has a unique `(senderId, windowStart)`, so the message is sent once even if Redis keys are lost. Details in [SLACK.md](SLACK.md).

The alert says how many emails the limit is holding back. The database alone cannot say: an email the limiter has just released is still `SCHEDULED` there until its worker claims it, a few milliseconds to half a second later, and with several workers a window's last few sends are all in that state at the moment the limit is reached. So the script also adds each released email's ID to a set for its window (`rel`), and the count leaves those out. Found by the three-process test, which reported 12 emails deferred when 9 were (D-45).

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

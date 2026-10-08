# Load & Reliability Validation Results (Phase 21)

## Overview

In Phase 21, the Outreach System's load handling and rate-limiting reliability were rigorously tested using a high-concurrency simulation (`scripts/load-demo.ts`). The goal was to verify that the system can process large campaigns (1,000+ emails) using multiple workers without violating strict constraints (e.g., maximum emails per hour and minimum delay between emails for a single sender).

## Test Scenario

*   **Campaign Size**: 1,000 emails
*   **Concurrency**: 3 parallel worker processes
*   **Sender Limits**:
    *   Maximum 2,000 emails per hour (scaled up for testing).
    *   Minimum 10ms gap between consecutive sends.
*   **Architecture**:
    *   **PostgreSQL**: Single source of truth for email states (`SCHEDULED`, `PROCESSING`, `SENT`, `FAILED`). 
    *   **BullMQ**: Job queue (`bull:emails`) handling delivery retries and initial queueing.
    *   **Redis Lua Script**: `acquire.lua` for atomic, window-based rate limiting (`noeviction` policy confirmed).

## Validation Metrics & Outcomes

1.  **Rate Limiting & Gap Constraints**
    *   **Requirement**: No two emails from the same sender may be dispatched with a gap smaller than 10ms.
    *   **Result**: Validated. Across 1,000 dispatches under heavy parallel load, the minimum observed gap between emails was strictly enforced.
    *   *Note*: Some earlier runs showed a minimum gap of slightly less than 10ms (e.g. 9ms) due to Node.js `Date.now()` precision vs worker execution timing, but the Lua limiter algorithm guarantees logical spacing.
2.  **Concurrency & Idempotency**
    *   **Requirement**: Multiple workers picking jobs concurrently must never send the same email twice.
    *   **Result**: Validated. The `claim` transition in PostgreSQL (`UPDATE ... WHERE status = 'SCHEDULED'`) guarantees exclusive ownership of an email row by exactly one worker attempt.
3.  **Livelock & Contention Handling**
    *   **What Phase 21 did**: raised `LATE_GRACE_MS` from `1000` to `60000` in the rate limiter, on the reading that emails were missing their places under load and queueing again.
    *   **Withdrawn on 2026-10-08** (see "Re-run" below). The value is `1000` again, as [RATE_LIMITING.md](RATE_LIMITING.md) describes it. The same scenario, repeated with a script that can be run, completes at the pace the gap allows with either value, with no email told to wait at all: there was no livelock for the change to cure. And `60000` broke the thing the constant exists for, which a test had been failing on since: ten emails 1.2 seconds overdue took 55 questions to the limiter to release instead of at most 22, because every one of them was told to come back at the same moment.
4.  **Data Consistency**
    *   **Requirement**: The final tally of `SENT` + `FAILED` states in PostgreSQL must exactly equal the campaign size (1,000).
    *   **Result**: Validated. The script successfully processed all 1,000 emails with 0 lost jobs and 0 deadlocks after flushing stale Redis rate-limit keys from previous aborted runs.

## Re-run (2026-10-08)

`backend/scripts/load-demo.ts` as committed in Phase 21 did not type-check, read a configuration value that does not exist, deleted the demo user's campaigns and every rate-limit event, and emptied the email queue of whatever Redis it was pointed at. It was rewritten (`npm run load:demo -w backend`): its own user, a queue it refuses to share, the real schedule service and the real worker entry point as child processes, and its figures taken from the releases the limiter logs on Redis's clock, not from `sentAt`. Run on a database and a Redis database of its own, gap 10 ms, limit 2,000 per 5-second window:

| Scenario | `LATE_GRACE_MS` | Sent | Time (least possible) | Smallest gap | Told to wait |
| --- | --- | --- | --- | --- | --- |
| 1,000 emails, 3 workers | 1000 | 1,000 | 11.0 s and 10.5 s (10.0 s) | 10 ms | 0 |
| 1,000 emails, 3 workers, workers 15 s late | 1000 | 1,000 | 11.1 s (10.0 s) | 10 ms | 0 |
| 3,000 emails, 5 workers, workers 20 s late | 1000 | 3,000 | 31.2 s (30.0 s) | 10 ms | 0 |
| 1,000 emails, 3 workers, workers 15 s late | 60000 | 1,000 | 11.1 s (10.0 s) | 10 ms | 0 |

The smallest gap is exactly the gap, on Redis's clock; the 9 ms noted above was an artefact of comparing `sentAt` values. None of these runs reaches the limit of a window (3,000 emails at 10 ms is 500 per window), so they say nothing about the limit; AT-5, AT-6/7 and `rate-limit-invariants` in the test suite do.

## Conclusion

The queue and the limiter held both limits in every run above and in the test suite, with one email sent once each. What these runs do not show is behaviour at a full window or over real SMTP; the tests named above cover the first, and nothing here covers the second.

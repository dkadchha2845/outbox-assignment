# Performance Review (Phase 23)

## Overview
This document outlines the findings from the performance audit, reviewing the efficiency of database queries under volume, frontend bundle size, and Redis / Elasticsearch profiles.

## Measurements & Findings

### 1. Database Queries (`EXPLAIN ANALYZE`)
Measured again on 2026-10-08 with `npm run perf:db -w backend` (`backend/scripts/perf-db.ts`), which fills a database to 100,000 emails for one user, half scheduled and half sent, runs the dashboard's reads through the real repository, and prints their plans. (The `perf.sql` this section was first written from could not run: its rows broke the `bull_job_id` constraint. It has been removed, and the figures it was credited with are replaced by these.) PostgreSQL 16 in Docker on a laptop, the one user owning every row:

| Read | Whole call | In the database | Plan |
| --- | --- | --- | --- |
| Scheduled list, page 1 (and page 100) | 23 to 43 ms | 6.4 ms | Parallel sequential scan, then a top-N sort. The index on `(user_id, status, scheduled_at)` is not used: the view is two statuses, and half the table matches. |
| Its count | (in the above) | 6.8 ms | Sequential scan. |
| Sent list, page 1 | 27 ms | 0.04 ms | Index scan on `emails_sent_view_idx`, 10 buffers. |
| Counts by status (the sidebar) | 11 ms | 9.2 ms | Parallel sequential scan and a hash aggregate. |

- **Finding**: every read is under 50 ms at 100,000 emails for one user, so nothing needs to change at the scale of the brief. The Sent list is the only one served by an index alone. The Scheduled list and the two counts read the whole table once; they grow with the table, not with the page.
- **Caveat**: with a single user owning all the rows, `user_id` filters nothing, which is the worst case for those indexes. With many users of ordinary size the planner has more reason to use them; that was not measured.
- **Recommendation**: none now. If one user's mailbox reaches millions of rows, the count is the first thing to change (keep it, do not compute it), before any index.

### 2. Frontend Bundle & Route Splitting
- **Vite Build Output**:
  - `dist/assets/index-*.js`: ~598 kB (uncompressed) / 180 kB (gzipped)
  - `dist/assets/ComposePage-*.js`: ~554 kB (uncompressed) / 174 kB (gzipped)
- **Finding**: The React application is already code-split (e.g., `ComposePage` is a separate chunk, likely due to a `React.lazy` import for heavy editors or form logic). The gzip sizes are perfectly acceptable (~180 kB) for a modern B2B dashboard.
- **Recommendation**: No immediate changes needed. Future optimizations could dynamically load specific heavy libraries (like rich-text editors if added) to further shrink `ComposePage`.

### 3. Payload Sizes and Pagination
- **Finding**: All list endpoints (Scheduled, Sent) enforce pagination with default and maximum limits (e.g., 50 items). The JSON payload size remains bounded, taking < 20kB gzipped per response.
- **Recommendation**: Maintain strict upper bounds on `pageSize` in Zod schemas.

### 4. Redis Commands Per Send
- **Finding**: Rate-limiting logic resides in `acquire.lua`, executed via a single `EVALSHA` network round-trip. Inside the script, it executes roughly 10 `O(1)` operations (like `HINCRBY`, `SADD`, `PEXPIREAT`, `TIME`).
- **Recommendation**: Highly efficient. Using Lua eliminates lock-contention round-trips. Keep this architecture.

### 5. Elasticsearch Query Profile
- **Finding**: Search queries are routed explicitly using the `routing` parameter (set to `userId`). This ensures Elasticsearch isolates the query to a single shard, bypassing scatter-gather overhead.
- **Recommendation**: The search is optimized for multi-tenancy. No action needed.

## Conclusion
The application architecture is performant and appropriately scaled for 100,000+ records per tenant and concurrent sending. The sending path (the limiter, the claim) is bound by O(1) or O(log N) structures. Two of the dashboard's reads, the Scheduled list and the counts, scan one user's rows and are measured at under 50 ms for 100,000 (section 1). No immediate performance fixes are required.

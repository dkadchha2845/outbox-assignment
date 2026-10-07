# Performance Review (Phase 23)

## Overview
This document outlines the findings from the performance audit, reviewing the efficiency of database queries under volume, frontend bundle size, and Redis / Elasticsearch profiles.

## Measurements & Findings

### 1. Database Queries (`EXPLAIN ANALYZE`)
Tested against a table with ~100,000 generated records using `psql` and `docker compose exec`:
- **`COUNT(*)` (Filtered by `status`)**: Uses an **Index Only Scan** on `emails_user_id_status_scheduled_at_idx`. Execution time is typically `< 0.05ms`.
- **List Queries (Ordered by `scheduled_at`)**: Also uses the same index. Execution time `< 0.05ms`.
- **List Queries (Ordered by `created_at`)**: Performs a Sort in memory (`top-N heapsort`). Execution time is fast (e.g., `< 0.3ms`) for small limits (50 rows) because PostgreSQL is efficient with `Limit`, but it lacks a dedicated index on `(user_id, created_at)`.
- **Recommendation**: The database is structurally sound for the expected scale. If filtering strictly by `created_at` becomes a bottleneck in the future for massive tenants, an index on `(user_id, created_at DESC)` could be added. No action needed now.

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
The application architecture is performant and appropriately scaled for 100,000+ records per tenant and concurrent sending. All limits are bound by O(1) or O(log N) data structures. No immediate performance fixes are required.

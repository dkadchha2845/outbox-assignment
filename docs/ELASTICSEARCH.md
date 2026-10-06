# Elasticsearch

Status: draft for review · 2026-10-06 · Elasticsearch 8, single node in Docker Compose

## 1. Role

PostgreSQL is the source of truth. Elasticsearch holds a derived, denormalized copy of each email for full-text search. It can be deleted and rebuilt at any time, and nothing else in the system depends on it being up.

| Read | Served by |
| --- | --- |
| Scheduled and Sent lists, counts, email detail | PostgreSQL |
| Search box and filters | Elasticsearch |

## 2. Index

A versioned index, `emails-v1`, behind the alias `emails`. All reads and writes go through the alias, so a mapping change is a new index, a reindex, and an alias switch with no downtime.

`dynamic` is `strict`: a document with an unmapped field is rejected, so the mapping stays deliberate.

| Field | Type | Notes |
| --- | --- | --- |
| `id` | keyword | Also the document `_id`. |
| `userId` | keyword | Present in the filter of every query. Also the routing key. |
| `campaignId`, `senderId` | keyword | |
| `senderEmail` | keyword, lowercase normalizer | |
| `recipient` | keyword, lowercase normalizer | Exact match. |
| `recipient.parts` | text, custom analyzer | Splits on `@`, `.`, `+`, `-`, `_` and lowercases, so `acme` or `john` finds `john.smith@acme.com`. |
| `recipient.prefix` | text, edge n-gram at index time | Search-as-you-type on the address. |
| `subject` | text | Standard analyzer. |
| `subject.keyword` | keyword, `ignore_above: 256` | Sorting and exact match. |
| `bodyText` | text | Plain text derived from the sanitized HTML on the server. HTML is never indexed. |
| `status` | keyword | |
| `scheduledAt`, `sentAt`, `failedAt`, `createdAt`, `updatedAt` | date | |
| `messageId` | keyword | |
| `failureReason` | text | |

Settings: one shard, zero replicas (single node; documented as a local-development choice).

## 3. Indexing

Indexing is asynchronous through the `search-index` BullMQ queue.

| Trigger | Job | Work |
| --- | --- | --- |
| Campaign scheduled | `index-campaign { campaignId }` | Pages through the campaign's emails 500 at a time and sends each page with the bulk API. |
| Email sent, failed, or deferred | `index-emails { emailIds }` | Reads the current rows and bulk-upserts them. |

Two properties make this safe:

- **The job carries IDs, not data.** The worker always reads the current row from PostgreSQL, so a retried or delayed job writes current state.
- **External versioning.** Each write uses `version_type: external` with the row's `version` column, which increments on every state change. Elasticsearch rejects a write older than what it holds, so jobs completing out of order cannot move a document backwards. A version conflict is treated as success.

Bulk responses are inspected per item; a partial failure fails the job so it retries.

## 4. When Elasticsearch is down

- Scheduling and sending are unaffected: they enqueue an index job and move on.
- Index jobs retry with exponential backoff (up to about an hour in total) and catch up when the cluster returns.
- If retries are exhausted, the job stays in the failed set, visible in Bull Board, and `npm run search:reindex` restores consistency.
- `GET /api/search/emails` returns `503 SEARCH_UNAVAILABLE`. The UI shows an inline message in the search results and the normal lists keep working.
- `/ready` reports Elasticsearch status without failing readiness.

## 5. Recovery

`npm run search:reindex` creates a fresh index, streams every email from PostgreSQL ordered by primary key in pages, bulk-indexes them, and moves the alias. It is idempotent and safe to run while the application is serving.

At API startup the index and alias are created if missing. Startup does not fail if Elasticsearch is unreachable; it logs a warning and the indexer creates the index on first successful contact.

## 6. Query

```
bool:
  filter:
    - term:  userId = <session user>            (always)
    - terms: status in [...]                    (optional)
    - term:  senderId = ...                     (optional)
    - range: scheduledAt between from and to    (optional)
  must (when q is present):
    multi_match:
      query: q
      fields: recipient^4, recipient.parts^3, recipient.prefix^2, subject^2, bodyText
      type: best_fields
      operator: and
highlight: subject, bodyText
sort: _score desc, scheduledAt desc   (scheduledAt desc alone when q is absent)
```

- The `userId` filter is added by the query builder itself and cannot be omitted by a caller. The search results contain everything the list needs, so there is no follow-up query to PostgreSQL per hit.
- Pagination uses `from` and `size` with `page × pageSize` capped at 10,000, Elasticsearch's default window. Deeper paging would need `search_after`; for a search box this cap is acceptable and documented.
- User input is only ever passed as a query value, never interpolated into a query string, so there is no query-injection surface.

## 7. Consistency

Search is eventually consistent. After a status change, the document updates when its index job runs, normally well under a second, plus Elasticsearch's refresh interval of one second. The lists that show status come from PostgreSQL and are always current.

## 8. Local setup

Elasticsearch runs as a single node with security disabled, bound to localhost, with a 1 GB heap and a named volume. Disabling security is a local-development decision only; the README states that a real deployment would enable TLS and API-key authentication, and the client is configured from `ELASTICSEARCH_URL` plus optional credentials so that change needs no code.

## 9. Tests

- Mapping: the index is created with the expected mapping; an unmapped field is rejected.
- Analyzer: `john`, `acme`, `acme.com`, and the full address each find `john.smith@acme.com`.
- Search by recipient, by subject, by status; date range; combined filters.
- Tenant isolation: a second user's matching email is never returned.
- Versioning: indexing an older version after a newer one leaves the newer document.
- Outage: with Elasticsearch stopped, scheduling succeeds, search returns `503`, and after restart the documents appear.

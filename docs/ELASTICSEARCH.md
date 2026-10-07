# Elasticsearch

Status: implemented (Phase 11) · 2026-10-07 · Elasticsearch 8.19, single node in Docker Compose · client `@elastic/elasticsearch` 8.19.2

## 1. Role

PostgreSQL is the source of truth. Elasticsearch holds a derived, denormalized copy of each email for full-text search. It can be deleted and rebuilt at any time, and nothing else in the system depends on it being up.

| Read | Served by |
| --- | --- |
| Scheduled and Sent lists, counts, email detail | PostgreSQL |
| Search box and filters | Elasticsearch |

## 2. Index

A versioned index, `emails-v1`, behind the alias `emails`. All reads and writes go through the alias, so a mapping change is a new index, a reindex, and an alias switch with no downtime.

`dynamic` is `strict`: a document with an unmapped field is rejected, so the mapping stays deliberate. Routing is required: every read and write names the user whose document it is. Every write goes through the alias with `require_alias`, so that a write arriving before the index exists fails instead of making Elasticsearch create an index of that name with guessed types.

The definition is in `src/modules/search/index-definition.ts`. `ensureIndex` creates the index and alias if the alias is missing, and is safe to call repeatedly and from several processes at once.

| Field | Type | Notes |
| --- | --- | --- |
| `id` | keyword | Also the document `_id`. |
| `userId` | keyword | Present in the filter of every query. Also the routing key. |
| `campaignId`, `senderId` | keyword | |
| `senderEmail` | keyword, lowercase normalizer | |
| `senderName` | keyword, not indexed | Returned with a hit; never searched. |
| `recipient` | keyword, lowercase normalizer | Exact match. |
| `recipient.parts` | text, custom analyzer | Splits on `@`, `.`, `+`, `-`, `_` and lowercases, so `acme` or `john` finds `john.smith@acme.com`. |
| `recipient.prefix` | text, edge n-grams of each part at index time (2 to 20 letters) | Search-as-you-type on the address: `smi` finds `smith`. The search text is analyzed without n-grams, so `smithers` does not. |
| `subject` | text | Standard analyzer. |
| `subject.keyword` | keyword, `ignore_above: 256` | Sorting and exact match. |
| `bodyText` | text | Plain text derived from the sanitized HTML on the server. HTML is never indexed. |
| `status` | keyword | |
| `scheduledAt`, `deferredUntil`, `sentAt`, `failedAt`, `createdAt`, `updatedAt` | date, `strict_date_optional_time` | |
| `messageId` | keyword | |
| `failureReason` | text | |

Settings: one shard, zero replicas (single node; documented as a local-development choice).

## 3. Indexing

Indexing is asynchronous through the `search-index` BullMQ queue.

| Trigger | Job | Work |
| --- | --- | --- |
| Campaign scheduled | `index-campaign { campaignId }` | Pages through the campaign's emails 500 at a time and sends each page with the bulk API. |
| Email sent, failed, or deferred | `index-emails { emailIds }` | Reads the current rows and bulk-upserts them. |

Both are added after the database commit, with a two-second limit on the add. If the job cannot be added, the schedule request or the send carries on and a warning is logged; that email is out of date in search until its next change or a reindex. The claim (`PROCESSING`) is not announced: it lasts as long as an SMTP conversation and would double the number of jobs.

The worker is `createSearchIndexWorker`, a third BullMQ worker in the worker process, four jobs at a time.

Two properties make this safe:

- **The job carries IDs, not data.** The worker always reads the current row from PostgreSQL, so a retried or delayed job writes current state.
- **External versioning.** Each write uses `version_type: external` with the row's `version` column, which increments on every state change. Elasticsearch rejects a write older than what it holds, so jobs completing out of order cannot move a document backwards. A version conflict is treated as success.

Bulk responses are inspected per item; a partial failure fails the job so it retries. The documents that were accepted stay written, and on the retry they count as up to date. One bulk request is kept under 5 MB whatever the length of the bodies.

**Nothing from a document is logged.** Elasticsearch's error messages quote field values, and the client's error objects carry the whole request. What is logged, and what BullMQ stores as a failed job's reason (which the queue dashboard shows), is a description: the kind of failure, Elasticsearch's error type, and counts (`describeSearchError`, `SearchIndexJobError`).

## 4. When Elasticsearch is down

- Scheduling and sending are unaffected: they enqueue an index job and move on.
- Index jobs retry with exponential backoff (ten tries, 7 s doubling, about an hour in total) and catch up when the cluster returns. While it is away each failure is a warning; only giving up is an error.
- If retries are exhausted, the job stays in the failed set, visible in Bull Board, and `npm run search:reindex` restores consistency.
- `GET /api/search/emails` returns `503 SEARCH_UNAVAILABLE` within the client's timeout. A missing index answers the same, not an empty page: "nothing matches" would be a false statement. The UI shows an inline message in the search results and the normal lists keep working.
- `/ready` reports Elasticsearch status without failing readiness.

## 5. Recovery

`npm run search:reindex -w backend` rebuilds the index from PostgreSQL (`src/modules/search/reindex.ts`):

1. Creates a new index with the current mapping under a name of its own (`emails-v1-<timestamp>`). The index in use is not touched.
2. Reads every email from PostgreSQL in ID order, a page at a time, and bulk-writes it to the new index with its version.
3. Moves the alias to the new index in one `_aliases` request, so a search made at any moment sees either the old index or the new one, whole.
4. Reads every email changed since the run began and writes it again through the alias. Changes made during the run went, through the index worker, to the old index; this is what carries them over.
5. Deletes the old index.

It is safe while the application is serving, and safe to run twice. If it fails part way, the alias has not moved and the half-filled index is removed. It also repairs the one state the application cannot repair by itself: a plain index sitting under the alias's name, which it replaces in the same atomic step.

It is the remedy for an emptied Elasticsearch, for index jobs that gave up after an hour, and for a mapping change (raise `INDEX_VERSION`, then reindex).

At API startup the index and alias are created if missing. Startup does not wait for this and does not fail if Elasticsearch is unreachable; it logs `ELASTICSEARCH_UNAVAILABLE` as a warning, and the indexer creates the index on its first write that finds the alias missing.

## 6. Query

```
bool:
  filter:
    - term:  userId = <session user>            (always, and first)
    - terms: status in [...]                    (optional)
    - term:  senderId = ...                     (optional)
    - range: scheduledAt between from and to    (optional, inclusive)
  must: one clause for each word of q (at most 12):
    multi_match:
      query: <the word>
      fields: recipient^4, recipient.parts^3, recipient.prefix^2, subject^2, bodyText
      type: best_fields, or bool_prefix for the last word
      operator: and
highlight: subject (whole), bodyText (two excerpts of 160 characters)
sort: _score desc, scheduledAt desc, id asc   (without q: scheduledAt desc, id asc)
routing: <session user>
```

- **The user filter cannot be left out.** `buildSearchRequest(userId, params)` takes the user's ID as its own argument and writes the filter itself, in filter context. A caller never writes it, so no caller can omit or alter it. The endpoint has no `userId` parameter, and an unknown query parameter is ignored.
- **User input is a value.** What was typed is the `query` of a `multi_match`, never part of a `query_string` that Elasticsearch would parse. `*`, `OR`, `userId:...`, quotes and brackets are words to look for.
- **Every word must match, each wherever it is.** One `multi_match` over the whole text with `operator: and` wants all words in the same field, so `acme invoice` (a recipient at acme, a subject about an invoice) found nothing. One clause per word finds it. A "word" can still be several tokens (`acme.com`, `follow-up`), and `operator: and` wants all of those.
- **The last word is a prefix.** It is the one still being typed: `invo` finds `invoice`. The words before it must match whole.
- **Highlights are not HTML.** Elasticsearch marks matches with two private-use characters (U+E000, U+E001), which are removed from everything that is indexed. The API cuts each highlighted string at those marks and returns segments: `[{ "text": "Meeting", "match": true }, { "text": " follow-up", "match": false }]`. The dashboard renders each as a text node. A subject such as `<img onerror=...>` comes back as exactly that text and is never markup anywhere on the way (D-48).
- The results contain everything a list row shows, so there is no follow-up query to PostgreSQL per hit. The owner's ID is left out of what is returned.
- Pagination uses `from` and `size` with `page × pageSize` capped at 10,000, Elasticsearch's default window; beyond it the request is refused with `422`. Deeper paging would need `search_after`; for a search box this cap is acceptable and documented. The ID is the last sort key, so equal results keep one order from page to page.

## 7. Consistency

Search is eventually consistent. After a status change, the document updates when its index job runs, normally well under a second, plus Elasticsearch's refresh interval of one second. The lists that show status come from PostgreSQL and are always current.

## 8. Local setup

Elasticsearch runs as a single node with security disabled, bound to localhost, with a 1 GB heap and a named volume. Disabling security is a local-development decision only; the README states that a real deployment would enable TLS and API-key authentication, and the client is configured from `ELASTICSEARCH_URL` plus optional credentials so that change needs no code.

## 9. Tests

All against the real Elasticsearch from Docker Compose, on an index of the tests' own (`emails-test`), deleted and recreated before each test. The helper refuses any name that does not end in `-test`.

| What | Where |
| --- | --- |
| Mapping, strictness, required routing, `require_alias`, analyzer output, twelve queries that must find an address and seven that must not; creating the index once, twice, and six times at once | `test/integration/search/index-definition.test.ts` |
| Document shape; versions in and out of order; paging; request size; missing index; a half-accepted bulk request; Elasticsearch unreachable | `test/integration/search/indexer.test.ts` |
| The queue with a real worker: current state at run time, only IDs in Redis, retries, the failed set, nothing private stored | `test/integration/worker/search-index-worker.test.ts` |
| 1,000 emails scheduled over HTTP and indexed from one job; sent, failed, and deferred emails reaching the index; jobs run in any order | `test/acceptance/search-indexing.test.ts` |
| AT-9: recipient, subject, body, status, dates, sender; the four requests the dashboard's views and filter make, as they make them; two-user isolation and eleven attempts to get round it; result shape; pages; validation; `503` | `test/acceptance/at-09-search.test.ts`, `test/unit/search/query.test.ts`, `test/unit/search/document.test.ts` |
| Reindex into nothing, over a drifted index, during changes, twice, over a made-up index, and failing part way | `test/integration/search/reindex.test.ts` |
| The API process starting with and without Elasticsearch; the reindex script as a process | `test/integration/search/processes.test.ts` |
| Outage: scheduling and sending carry on, search answers `503`, `/ready` stays `200`, and six waiting jobs catch up afterwards | `test/acceptance/search-outage.test.ts` (network cut, every run) and `search-outage.docker.test.ts` (container stopped and started; `npm run test:outage -w backend`) |

The outage scenario is one body run two ways (D-49). In every test run, a TCP relay in front of Elasticsearch stops listening and drops its connections, which to the application is what a stopped container looks like, and which cannot leave other tests without Elasticsearch if it fails half way. On request, the container is really stopped with `docker compose stop elasticsearch` and started again; last run 2026-10-08, passed.

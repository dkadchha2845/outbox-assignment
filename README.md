# ReachInbox Email Scheduler

An email job scheduler and dashboard built for the ReachInbox (Outbox Labs) hiring assignment. Emails are scheduled through an API, held as BullMQ delayed jobs in Redis, sent through Ethereal SMTP by a separate worker, throttled per sender across any number of workers, and shown in a React dashboard.

**Status: in development.** The system design is complete; implementation is in progress. This README is replaced by the full setup and architecture guide in Task 24.2.

## Where to look now

| Topic | Document |
| --- | --- |
| Requirements | [docs/PRD.md](docs/PRD.md) |
| System design | [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) |
| Queues, restart safety, idempotency | [docs/QUEUE_DESIGN.md](docs/QUEUE_DESIGN.md) |
| Rate limiting | [docs/RATE_LIMITING.md](docs/RATE_LIMITING.md) |
| Schema | [docs/DATABASE.md](docs/DATABASE.md) |
| REST contract | [docs/API_SPEC.md](docs/API_SPEC.md) |
| Decisions and trade-offs | [docs/DECISIONS.md](docs/DECISIONS.md) |
| Progress | [docs/TASKS.md](docs/TASKS.md) |

## Layout

```
backend/    Express API and BullMQ workers (TypeScript)
frontend/   React dashboard (TypeScript, Tailwind CSS)
docs/       Design documents and the task tracker
```

## Requirements

Node.js 22 or newer and Docker.

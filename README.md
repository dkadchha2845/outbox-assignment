# ReachInbox Outreach System

A full-stack system designed to schedule, rate-limit, and send outreach emails securely and reliably.

## Features Implemented

### Backend
- **Scheduler**: Utilizes BullMQ to process delayed jobs exactly on time. Jobs trigger standard Nodemailer transport flows.
- **Persistence**: PostgreSQL is the source of truth for email status (SCHEDULED, SENT, FAILED, CANCELLED). Restarting the worker will seamlessly re-queue and claim any emails that missed their execution window, preventing lost sends.
- **Rate Limiting**: Enforced via an atomic Lua script in Redis. Hard limits (e.g. 2000 per hour) and gap limits (e.g. 10ms between sends) are strictly respected. Emails that exceed the limit are deferred rather than dropped.
- **Concurrency**: Scale-out ready. BullMQ manages lock contention so multiple worker nodes can consume the same queue securely.
- **Security**: OAuth PKCE authentication, AES-256-GCM encryption for credentials at rest, and strict cookie-based sessions.
- **Full Text Search**: Elasticsearch indexing enables lightning-fast search across campaign subjects and bodies.

### Frontend
- **Auth UI**: Secure Google Login and logout flows.
- **Dashboard UI**: Metrics cards tracking emails Scheduled, Sent, and Failed. Interactive visual charts.
- **Tables**: Paginated tables for Scheduled and Sent emails with dynamic data fetching.
- **Compose UI**: A fully-featured multi-step wizard to create email campaigns (Recipients, Subject, Body, and Schedule).
- **Search UI**: Elasticsearch-powered global search that highlights exact text matches inside emails.
- **Slack UI**: Integration settings to map system events (email sent, failed) to a Slack Webhook.

## Architecture Overview
- **Scheduling**: The backend writes the email intent to PostgreSQL and schedules a delay job in BullMQ. BullMQ wakes up the worker at `scheduledAt`.
- **Persistence on Restart**: On startup, a boot job checks PostgreSQL for `SCHEDULED` emails whose `scheduledAt` is in the past. It injects them back into the BullMQ queue for immediate processing.
- **Rate Limiting & Concurrency**: Workers call `acquire.lua` on Redis before dispatching. If the limit is reached, it returns a `WAIT` response with the ms to delay, and the worker re-defers the job. Concurrency is handled by BullMQ's native locking, ensuring no two workers pick up the same email.

## Setup Instructions

### Prerequisites
- Node.js v20+
- Docker Desktop (for Postgres, Redis, Elasticsearch)

### 1. Environment Variables & Ethereal Email
Create a `.env` file in the root based on `.env.example`:
```bash
cp .env.example .env
```
Fill out the following:
- `SESSION_SECRET`: A string of at least 32 characters.
- `ENCRYPTION_KEY`: A 32-byte Base64 string. Generate using: `node -e "console.log(crypto.randomBytes(32).toString('base64'))"`
- **Ethereal Email**: Go to [Ethereal Email](https://ethereal.email/) and create a free test account. 
  Add to your `.env`:
  ```env
  ETHEREAL_USER="your-ethereal-email@ethereal.email"
  ETHEREAL_PASS="your-ethereal-password"
  ```
- **Google Auth** (Optional for dev, use Bypass):
  ```env
  GOOGLE_CLIENT_ID="your_client_id"
  GOOGLE_CLIENT_SECRET="your_client_secret"
  ```

### 2. Start Data Stores
Run the backing services using Docker:
```bash
docker compose up -d
```

### 3. Run Backend (API & Worker)
```bash
cd backend
npm install --include=dev
# Setup the database schema
npm run db:deploy
# Build the typescript files
npm run build
# Start the Express API (Port 4000)
npm run start
# Start the BullMQ Worker (in a new terminal)
npm run start:worker
```
*(Bull Board is available at `http://localhost:4000/admin/queues` using the Dashboard credentials in your `.env`)*

### 4. Run Frontend
In a new terminal:
```bash
cd frontend
npm install
npm run dev
```
Open `http://localhost:5173` to view the app!

## Hosted deployment
The dashboard is on Vercel and the API on Render, behind one address: Vercel passes `/api` and `/auth` on to the API (`frontend/vercel.json`), so the session cookie stays first-party. The settings each service needs, and how to check a deployment, are in [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md).

## Assumptions & Trade-offs
1. **Infrastructure**: Assumed Docker is acceptable for running Redis, Postgres, and Elasticsearch locally to match standard B2B enterprise stacks.
2. **Rate Limiting**: Rate limits are bounded per-sender, not globally across the entire tenant. This reflects real-world constraints where SMTP limits are per-mailbox.
3. **Drafts**: A "Draft" status was bypassed in favor of a direct "SCHEDULED" pipeline. Users must fully form the campaign in the Compose wizard before submitting.
4. **Third Party Integrations**: The Ethereal fallback acts as a zero-friction way to test the system end-to-end without users burning their real domains.

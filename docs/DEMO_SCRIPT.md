# Demo Script (5 Minutes Max)

**Preparation**:
1. Run `docker compose up -d`
2. Start API: `npm run dev:api`
3. Start Worker: `npm run dev:worker`
4. Start Frontend: `npm run dev`
5. Make sure the database is clean (no stale data).
6. Log in via bypass or Google Auth.

**0:00 - 0:45 | Dashboard & Auth**
- Show the login screen. Click bypass (if local) or Google Auth to log in.
- Arrive at the Dashboard. Show the empty metrics cards (0 Scheduled, 0 Sent).
- Explain briefly: "The backend is separated into an API server and a background BullMQ worker handling the loads."

**0:45 - 1:45 | Creating a Scheduled Email**
- Navigate to the "Compose" page.
- Enter multiple recipients (e.g. `test1@example.com`, `test2@example.com`).
- Fill in a catchy Subject and Body.
- Pick a scheduled time that is 30 seconds into the future.
- Click **Schedule Campaign**.
- **Action**: Quickly navigate to the "Scheduled" tab to show the emails resting there in the UI.

**1:45 - 2:30 | Processing & Execution**
- Wait for the clock to hit the 30-second mark.
- Refresh or watch the "Scheduled" table empty out.
- Go to the "Sent" tab to show the emails have moved states.
- Open the terminal running `npm run dev:worker` to show the logged output of the processed jobs.
- Explain: "BullMQ picks up the job precisely when `scheduledAt` passes, rate limits it via Redis, and sends it out."

**2:30 - 3:30 | Reliability (Restart Scenario)**
- Back to Compose. Create another email scheduled 1 minute into the future.
- **Action**: Kill the worker process (`Ctrl+C` in the worker terminal).
- Wait for the scheduled time to pass.
- Show the UI: The email is still in "Scheduled" state because the worker was down.
- **Action**: Restart the worker (`npm run dev:worker`).
- Show the terminal: The bootup `check-db` job finds the missed email, re-queues it, and immediately processes it!
- Show the UI: Refresh and it is now "Sent".

**3:30 - 4:30 | Search & Slack Integration**
- Navigate to the Search bar. Type a word from the body of the previous emails.
- Show the Elasticsearch results with highlighted snippets.
- Briefly click on "Settings" to show the Slack Webhook integration panel where events are pushed.

**4:30 - 5:00 | Outro**
- Recap the scale (tested to 100,000 queries, 2000 emails/hr limits).
- End demo.

# Hosted deployment

Status: the routing was verified on a Vercel preview on 2026-10-08. The Google round trip on the hosted address is not verified until the settings in section 3 are in place (see section 5).

## 1. Topology

```
Browser ──▶ https://reachinbox-one-zeta.vercel.app        (Vercel: the dashboard's files)
              ├─ /api/*   ──▶ https://reachinbox-api-etm0.onrender.com/api/*    (Render: the API)
              ├─ /auth/*  ──▶ https://reachinbox-api-etm0.onrender.com/auth/*
              └─ anything else ──▶ /index.html                                  (the application)
```

The browser talks to one origin, exactly as it does behind Vite in development. The rules are in [`frontend/vercel.json`](../frontend/vercel.json); `frontend/src/app/deployment.test.ts` checks their order and what they pass on.

The worker is a second process from the same build (`npm run start:worker -w backend`) with the same environment. Nothing reaches it over HTTP.

## 2. Why one origin

The session cookie is `HttpOnly`, `Secure`, `SameSite=Lax`, and belongs to the host that set it (AUTH.md, section 3). `vercel.app` and `onrender.com` are different sites, so a dashboard on one calling an API on the other never sends that cookie: Google login would succeed, the browser would return to the dashboard, and `GET /api/auth/me` would answer `401` every time. With the API behind the dashboard's own address the cookie is the dashboard's, the CSRF origin check sees the dashboard's origin, and nothing in the application differs from development. The alternatives are in D-64.

Three consequences, each a setting in section 3:

- The bundle must call its own origin. `VITE_API_BASE_URL` is for an API on another host of the **same site** (`api.example.com` beside `app.example.com`) and must not be set here. The build command in `vercel.json` empties it, so a value left in the Vercel project cannot undo the routing.
- Google must return the browser to the dashboard's address, because that is where the cookie of the started login is: `GOOGLE_CALLBACK_URL` is on the dashboard's host, not the API's.
- The API sits behind proxies that end the TLS. It sets a `Secure` cookie only when it trusts them to say the request was https: `TRUST_PROXY` must be at least 1. The API refuses to start otherwise (`apiConfigProblems`, `backend/src/config/index.ts`).

The queue dashboard (`/admin/queues`) is not passed on. It stays on the API's own host, behind its own password.

## 3. Settings

### Render (the API, and the worker if it is a separate service)

| Variable | Value |
| --- | --- |
| `FRONTEND_URL` | `https://reachinbox-one-zeta.vercel.app` |
| `TRUST_PROXY` | `3`. Section 4 says how that was measured. |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` | From the Google Cloud OAuth client. |
| `GOOGLE_CALLBACK_URL` | `https://reachinbox-one-zeta.vercel.app/auth/google/callback` |
| `NODE_ENV` | `production` (read-only queue dashboard, JSON logs, and the production rules of `env.ts`). |
| `SLACK_REDIRECT_URI` (if Slack is used) | `https://reachinbox-one-zeta.vercel.app/api/slack/callback` |
| `ELASTICSEARCH_URL`, `ELASTICSEARCH_API_KEY` | A hosted cluster. Without one the API runs and search answers `503`. After the first connection: `npm run search:reindex -w backend`. |
| `DATABASE_URL`, `REDIS_URL`, `SESSION_SECRET`, `ENCRYPTION_KEY` | As in `.env.example`. |

### Google Cloud Console (the OAuth client)

- Authorized redirect URI: `https://reachinbox-one-zeta.vercel.app/auth/google/callback`, exactly.
- OAuth consent screen: while its status is "Testing", only the listed test users can sign in. Publish it, or add each reviewer's account. The scopes (`openid email profile`) need no verification by Google.

### Vercel (the dashboard)

- Root Directory: `frontend`. Framework preset: Vite.
- No `VITE_API_BASE_URL`. Remove it if it is there.

### Slack (if used)

- Redirect URL: `https://reachinbox-one-zeta.vercel.app/api/slack/callback`.

### A different API address

The API's address is written in `frontend/vercel.json`, twice, because that file cannot read a variable. Change both lines and deploy.

## 4. `TRUST_PROXY`: the exact number

**3**, measured on 2026-10-08, and the same whether a request comes through the dashboard's address or straight to the API's.

Any number from 1 up is enough for the session cookie. The number also decides which address the request limits count (`http/middleware/rate-limit.ts`), and there only one value is right:

| `TRUST_PROXY` | What was counted |
| --- | --- |
| 1 | One of Render's own addresses (`10.x.x.x`, a few in turn). Every anonymous visitor shares those counters. |
| 3 | The visitor's address. |
| 4 | Whatever the caller wrote last in an `X-Forwarded-For` header of their own, through the dashboard as well: Vercel passes that header on. A caller could pick a new address for every request and never reach a limit. |

How it was measured, for the day the hosting changes. Every API response carries `RateLimit-Policy: ...; pk=:<key>:`, where the key is base64 of the first twelve hex digits of `sha256("ip:<address>")`. The first command prints the key of this machine's public address; the next two must print that same key, forged header or not:

```bash
node -e 'const a=process.argv[1];console.log(Buffer.from(require("crypto").createHash("sha256").update("ip:"+a).digest("hex").slice(0,12)).toString("base64"))' "$(curl -s https://api.ipify.org)"
curl -s -o /dev/null -D - https://reachinbox-one-zeta.vercel.app/api/auth/me | grep -i ratelimit-policy
curl -s -o /dev/null -D - -H 'X-Forwarded-For: 203.0.113.9' https://reachinbox-one-zeta.vercel.app/api/auth/me | grep -i ratelimit-policy
```

If the third differs from the first two, the number is too high. If the second is not this machine's key, it is too low. A signed-in user is counted by user ID, not by address, so this affects anonymous requests and the login routes (20 a minute per address).

## 5. Checking a deployment

1. `https://reachinbox-one-zeta.vercel.app/login` opens the login page, also after a reload.
2. `curl -i https://reachinbox-one-zeta.vercel.app/api/auth/me` answers `401` with the API's own JSON envelope and an `X-Request-Id`: the request reached the API through the dashboard's address.
3. `curl -si https://reachinbox-one-zeta.vercel.app/auth/google | grep -i -E '^(location|set-cookie)'` shows a redirect to `accounts.google.com` and a `rib.sid` cookie marked `Secure`. A redirect to `/login?error=not_configured` means the Google variables are not set on the API.
4. In a browser: sign in with Google, land on `/scheduled`, reload, and still be signed in.
5. `curl -s https://reachinbox-api-etm0.onrender.com/ready` lists `database`, `redis`, and `elasticsearch` as `up`.

Verified on the hosted address (2026-10-08, after the settings of section 3 were made): steps 1 to 3, including the `Secure`, `SameSite=Lax` cookie of step 3; a write from the dashboard's origin is accepted and one from another origin is refused; and Google accepts the request, showing its sign-in page "to continue to reachinbox-one-zeta.vercel.app". Not verified here: step 4 from signing in onward, which needs a person with a Google account. Step 5 reported `elasticsearch: down` (section 7).

## 6. Limits of the free plans

- On Render's free plan a web service is stopped after a period without requests and takes most of a minute to start again. During that time the dashboard shows "Can't reach the server" with a retry, not the login page.
- A delayed job fires only while a worker process is running. If the worker is stopped with the service, an email due in that time is sent when the worker next starts, not at its time: nothing is lost and nothing is sent twice, but it is late. An always-on worker is the fix.

## 7. Search: a hosted Elasticsearch

Everything but search works without it: `/ready` says `elasticsearch: down`, the search box answers `503`, and scheduling and sending are not affected. To have search on the hosted site the API and the worker need a cluster they can both reach.

What the cluster has to be:

- **Elasticsearch 8.** The client is `@elastic/elasticsearch` 8.19 and development runs 8.19. Not OpenSearch, and not an Elasticsearch 7.10 from a provider that stopped there: the client checks that it is talking to Elasticsearch and refuses anything else. Not an Elastic Cloud *Serverless* project either: the index is created with a shard and replica count (`index-definition.ts`), which Serverless does not accept. This application has only been run against the Compose Elasticsearch; a hosted cluster is untested until someone does step 6 below.
- **Reachable from Render over https.** `http://localhost:9200` is the development default and means nothing on Render.
- **Behind an API key**, given as `ELASTICSEARCH_API_KEY`.

With Elastic Cloud (a hosted deployment has a trial period and is paid after it):

1. Create a **Hosted deployment**, version 8.19, smallest size, in a region near the Render service.
2. Copy its **Elasticsearch endpoint** (`https://<name>.es.<region>.<provider>.elastic-cloud.com`). That is `ELASTICSEARCH_URL`.
3. In Kibana: Stack Management, API keys, Create API key. Copy the **Encoded** value. That is `ELASTICSEARCH_API_KEY`.
4. Set both on the Render API service **and** the worker. The API searches; the worker is what writes to the index.
5. Deploy. The API creates the index and its alias at startup (`ELASTICSEARCH_INDEX_CREATED` in its log).
6. Emails that already exist are not in a new index. Once, from a checkout with `DATABASE_URL`, `ELASTICSEARCH_URL`, and `ELASTICSEARCH_API_KEY` set to the hosted values: `npm run search:reindex -w backend`. Then `/ready` says `elasticsearch: up`, and a search in the dashboard finds them.

When it still says `down`, the API's log has the reason, in the line with `"event":"ELASTICSEARCH_UNAVAILABLE"` written at startup:

| In that line | It means |
| --- | --- |
| `"kind":"unavailable"`, `"type":"ConnectionError"` or `"TimeoutError"` | The address is wrong or cannot be reached from Render. |
| `"status":401` or `403` | No API key, a wrong one, or one without rights on the `emails` indices. |
| `"type":"ProductNotSupportedError"` | The address answers, and is not Elasticsearch 8 (OpenSearch, or an older server). |
| `"status":400` | The cluster refused the index settings: a Serverless project. |


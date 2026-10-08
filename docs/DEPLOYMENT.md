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
| `TRUST_PROXY` | `1` at least. See section 4 for the exact number. |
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

`1` is enough for the session cookie. The number also decides which address the request limits count (`http/middleware/rate-limit.ts`): too low and every visitor shares one counter, the proxy's; too high and a caller who reaches the API's own host directly can choose the address it is counted under. The right value is the number of proxies between the browser and the process (Vercel, and whatever Render puts in front), and it has to be measured, not guessed.

To measure: every API response carries `RateLimit-Policy: ...; pk=:<key>:`, where the key is base64 of the first twelve hex digits of `sha256("ip:<address>")`. The value is right when a request made through the dashboard's address from a known public address carries that address's key:

```bash
node -e 'const a=process.argv[1];console.log(Buffer.from(require("crypto").createHash("sha256").update("ip:"+a).digest("hex").slice(0,12)).toString("base64"))' "$(curl -s https://api.ipify.org)"
curl -s -o /dev/null -D - https://reachinbox-one-zeta.vercel.app/api/auth/me | grep -i ratelimit-policy
```

A signed-in user is counted by user ID, not by address, so a wrong number affects only anonymous requests and the login routes (20 a minute per address).

Measured on 2026-10-08 with `TRUST_PROXY=1`: the address counted is one of Render's own (`10.x.x.x`, a few of them in turn), directly and through the dashboard alike. So 1 is too low for the limits, and every anonymous visitor shares those few counters. Through the dashboard a number that is too high still finds the visitor's address, because Vercel replaces `X-Forwarded-For` with the address it saw; `4` is the value to try next, checked with the commands above.

## 5. Checking a deployment

1. `https://reachinbox-one-zeta.vercel.app/login` opens the login page, also after a reload.
2. `curl -i https://reachinbox-one-zeta.vercel.app/api/auth/me` answers `401` with the API's own JSON envelope and an `X-Request-Id`: the request reached the API through the dashboard's address.
3. `curl -si https://reachinbox-one-zeta.vercel.app/auth/google | grep -i -E '^(location|set-cookie)'` shows a redirect to `accounts.google.com` and a `rib.sid` cookie marked `Secure`. A redirect to `/login?error=not_configured` means the Google variables are not set on the API.
4. In a browser: sign in with Google, land on `/scheduled`, reload, and still be signed in.
5. `curl -s https://reachinbox-api-etm0.onrender.com/ready` lists `database`, `redis`, and `elasticsearch` as `up`.

Verified on the hosted address (2026-10-08, after the settings of section 3 were made on Render): steps 1 to 3, including the `Secure`, `SameSite=Lax` cookie of step 3 and a `redirect_uri` on the dashboard's address; a write from the dashboard's origin is accepted and one from another origin is refused. Not verified: step 4. Google answered `Error 400: redirect_uri_mismatch`, which means the redirect URI of section 3 is not yet on the OAuth client in Google Cloud Console. Step 5 reported `elasticsearch: down`.

## 6. Limits of the free plans

- On Render's free plan a web service is stopped after a period without requests and takes most of a minute to start again. During that time the dashboard shows "Can't reach the server" with a retry, not the login page.
- A delayed job fires only while a worker process is running. If the worker is stopped with the service, an email due in that time is sent when the worker next starts, not at its time: nothing is lost and nothing is sent twice, but it is late. An always-on worker is the fix.

# Authentication and Sessions

Status: draft for review · 2026-10-06

## 1. Approach

Google OAuth 2.0 authorization code flow with PKCE, handled entirely by the backend. The browser never sees a Google token. After login the backend issues its own server-side session.

| Option | Verdict |
| --- | --- |
| **Backend code flow, server-side session in Redis** | Chosen. Logout really revokes access, no tokens in browser storage, one cookie. |
| Google Identity Services button in the SPA, ID token posted to the backend | Workable, but pushes token handling into the browser and still needs a session. |
| Stateless JWT in a cookie | Cannot be revoked before expiry without a server-side list, which is a session store under another name. |

## 2. Login flow

```
Browser                     API                                Google
  │  GET /auth/google        │                                   │
  │─────────────────────────▶│ create state, nonce, PKCE verifier│
  │                          │ store them in a pre-login session │
  │◀──── 302 to Google ──────│                                   │
  │──────────────────────────────────────────────────────────────▶ consent
  │◀──── 302 /auth/google/callback?code&state ────────────────────│
  │─────────────────────────▶│ compare state (constant time)     │
  │                          │ exchange code + verifier ─────────▶
  │                          │◀──────────── ID token ────────────│
  │                          │ verify signature, iss, aud, exp, nonce, email_verified
  │                          │ upsert User and OAuthAccount (one transaction)
  │                          │ regenerate session ID, store userId
  │◀──── 302 FRONTEND_URL ───│                                   │
```

- Scopes: `openid email profile`. No offline access is requested and no Google tokens are stored, because the application never calls Google on the user's behalf.
- Accounts whose `email_verified` is false are rejected.
- Users are matched on Google's `sub`, not on email.
- State, nonce, and verifier are single-use: the callback deletes them from the session before doing anything else, so a callback can be neither replayed nor retried.
- The state is checked first. A callback whose state does not match is treated as forged, and nothing else in it is read, including its `error` parameter.
- A login left unfinished for more than ten minutes is refused.
- A first login is attached to an existing user with the same verified email only if that user has no Google account yet (this is how seeded data becomes yours). If that user already has a different Google account, the login is refused: email addresses get reassigned, so a matching email is not proof of being the same person.
- The email stored for a user is not changed by later logins; the Google account ID is the identity.
- The library's error messages contain the raw ID token, so they are never logged or shown. A refusal carries a short reason code and nothing else.
- A user who has no sender is given a default one as part of logging in: an Ethereal mailbox of their own, named after them (or the account in `ETHEREAL_USER`, when set). The check runs on every login, so if Ethereal was unreachable the first time, the next login creates it. A failure to create the mailbox is logged (`SENDER_PROVISION_FAILED`) and never blocks the login; the user can also add a sender from the dashboard. See D-35.

When a login is refused, the browser is sent to `FRONTEND_URL/login?error=<code>`. The target is fixed and nothing from the request is reflected into it.

| Code | Meaning |
| --- | --- |
| `not_configured` | Google credentials are not set on the server. |
| `access_denied` | The user declined on Google's consent screen. |
| `oauth_state_mismatch` | The callback did not belong to a login this browser started. |
| `login_expired` | More than ten minutes passed between starting and finishing. |
| `email_not_verified` | Google has not verified the account's email address. |
| `account_conflict` | The email already belongs to a user with a different Google account. |
| `oauth_failed` | Google rejected the code, or the ID token failed a check. |
| `server_error` | Something on our side failed; the cause is in the log. |

## 3. Session

| Property | Value |
| --- | --- |
| Store | Redis, key prefix `sess:`, through our own store on ioredis (`connect-redis` supports only the `redis` client) |
| Cookie name | `rib.sid` |
| Flags | `HttpOnly`, `SameSite=Lax`, `Secure` when `NODE_ENV=production` or `FRONTEND_URL` is https, `Path=/` |
| Lifetime | 7 days, rolling |
| Contents | `userId` only; the user is loaded per request |
| Fixation | Session ID regenerated on login |
| Signing | `SESSION_SECRET`, at least 32 characters, validated at startup |

Logout destroys the Redis entry and clears the cookie, so a copied cookie stops working immediately. It ends only the session that asked; the same user's other devices stay signed in. `POST /api/auth/logout` is public and idempotent: it returns `204` with or without a session.

No session is created for an anonymous request, and a cookie with a bad signature is discarded without touching Redis. A session that exists only because a login was started lives for ten minutes, the same as the attempt; completing the login replaces it with a session that has the full seven days. If Redis is unreachable, a request that carries a session cookie gets `503`, not `500`.

## 4. CSRF

The session cookie is `SameSite=Lax`, so it is not sent on cross-site POST requests. Note that the allowlist has exactly one entry: a write from a page served by the API's own origin (`http://localhost:4000`) is refused too, which is why a quick test from the browser console on an API URL gets `403`. Call from the dashboard's origin, or from a tool that sends no `Origin` header. In addition, a middleware rejects any non-GET request whose `Origin` header is not `FRONTEND_URL` (`403 ORIGIN_NOT_ALLOWED`). No state-changing endpoint uses GET, with the necessary exception of the OAuth entry points, which are protected by their own state parameter.

## 5. Authorization

- `requireAuth` loads the user from the session or returns `401`. It is installed on the `/api` router itself, so access is denied by default: a route added later is protected without anyone remembering to protect it, and an unknown `/api` path answers `401` to an anonymous caller and `404` only to a signed-in one.
- The few public `/api` routes are registered above the guard. A test inspects the router and fails if a route appears there that is not on its list.
- The user is loaded from the database on every request. A session holds only the ID, so a deleted user loses access at once.
- Request limits count a signed-in user by ID and an anonymous client by address; login routes always count by address.
- Every repository method that reads or writes user-owned data takes `userId` and puts it in the `WHERE` clause. There is no "load by ID, then check owner" pattern.
- A resource that exists but belongs to someone else returns `404`.
- Integration tests create two users and assert that each endpoint refuses the other user's IDs.

## 6. Development topology

Vite serves the SPA on port 5173 and proxies `/api` and `/auth` to the API on port 4000, so the browser talks to one origin. Google's redirect goes to `http://localhost:4000/auth/google/callback`; cookies are scoped by host, not port, so the session cookie set there is sent on proxied requests from 5173.

### Hosted

The same shape, with Vercel in the place of Vite: `/api` and `/auth` on the dashboard's address are passed to the API, so the browser still talks to one origin and the cookie is the dashboard's. Google's redirect goes to the dashboard's address (`https://<dashboard>/auth/google/callback`), not the API's. The API is behind proxies that end the TLS, and sets its `Secure` cookie only when `TRUST_PROXY` is at least 1; it refuses to start otherwise. A dashboard that called the API on a host of another site would never be signed in: `SameSite=Lax` keeps the cookie off those requests. Settings and checks are in [DEPLOYMENT.md](DEPLOYMENT.md); the choice is D-64.

### The dashboard's side

The dashboard asks `GET /api/auth/me` once and shares the answer (`frontend/src/hooks/useAuth.ts`). It keeps nothing about the session itself: no token, nothing in `localStorage` or `sessionStorage`. The cookie is `HttpOnly`, so its JavaScript could not read it if it tried.

| The server says | The dashboard shows |
| --- | --- |
| Not asked yet, or not answered yet | A loading state. Neither the page nor the login page: showing either would be a guess. |
| A user | The page. On `/login`, a redirect to `/scheduled`. |
| `401` | The login page, with the protected address replaced in history. |
| Nothing (no network, `5xx`), after two more tries | "Can't reach the server" with a retry. Not the login page: the user may well still be signed in. |
| `401` to any later request | The session and everything fetched under it are removed from memory, and the login page is shown. Handled once, in `app/providers.tsx`. |
| A later check fails for another reason | Nothing changes. One failed refresh is not a sign-out. |

Signing out calls `POST /api/auth/logout` and forgets the session only when the server has confirmed it; if the request fails, the user is told and stays signed in, because the session still works.

These guards are for what a person sees. They are not the access control: every API route checks the session itself (section 5).

## 7. Google Cloud setup (for the README)

1. Create a project and configure the OAuth consent screen (External, Testing), adding your Google account as a test user.
2. Create an OAuth client of type "Web application".
3. Authorized redirect URI: `http://localhost:4000/auth/google/callback`.
4. Put the client ID and secret in `.env` as `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET`; set `GOOGLE_CALLBACK_URL` to the redirect URI.

## 8. Testing

- Unit and integration tests run the real `google-auth-library` code against a local stand-in for Google's token and key endpoints (`backend/test/helpers/google-stub.ts`). The stand-in signs real RS256 tokens and enforces PKCE, single-use codes, and client credentials. Covered: forged, missing, and replayed state; login CSRF; expired login; wrong PKCE verifier; reused code; forged signature; wrong audience; wrong issuer; expired token; wrong nonce; unverified email; user cancel; first login; repeat login; account conflict; session rotation; Redis outage.
- Browser end-to-end tests need a session without a Google account. A `POST /auth/test-login` route exists only when `E2E_AUTH_BYPASS_SECRET` is set, and requires that secret in the request. The environment validation accepts that variable only when `NODE_ENV` is `test`, so a development or production server that has it set refuses to start.
- The real Google round trip is verified by hand and recorded in [QA_CHECKLIST.md](QA_CHECKLIST.md). It is not reported as working until that has been done.

## 9. Login screen and the Figma

The Figma login card also shows email and password fields, a divider, and a green Login button. The brief requires only Google login. The recommendation in [PRD.md](PRD.md#17-open-questions) (OQ-1) was to ship Google only and omit those fields, and that is what Phase 14 built: the card, the title, and "Login with Google" at the Figma's positions, with one line of text where the fields were. A side-by-side capture is in [DESIGN.md](DESIGN.md#2-comparison-with-the-figma).

"Login with Google" is a link to `/auth/google`, not a button with a click handler: the browser goes to the API, the API sends it to Google, and Google sends it back. The page makes no request for it.

When a login is refused the API redirects to `/login?error=<code>`. The page turns the eight codes of section 2 into sentences and shows a general sentence for anything else. The parameter is used only to look a sentence up, with an own-property check; it is never displayed, so a crafted link cannot put text on the login page.

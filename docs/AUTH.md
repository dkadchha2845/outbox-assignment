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
- State, nonce, and verifier are single-use and removed from the session at the callback.
- On first login a default sender is provisioned for the user (see [DATABASE.md](DATABASE.md)).

## 3. Session

| Property | Value |
| --- | --- |
| Store | Redis, key prefix `sess:` |
| Cookie name | `rib.sid` |
| Flags | `HttpOnly`, `SameSite=Lax`, `Secure` when `NODE_ENV=production`, `Path=/` |
| Lifetime | 7 days, rolling |
| Contents | `userId` only; the user is loaded per request |
| Fixation | Session ID regenerated on login |
| Signing | `SESSION_SECRET`, at least 32 characters, validated at startup |

Logout destroys the Redis entry and clears the cookie, so a copied cookie stops working immediately.

## 4. CSRF

The session cookie is `SameSite=Lax`, so it is not sent on cross-site POST requests. In addition, a middleware rejects any non-GET request whose `Origin` header is not `FRONTEND_URL` (`403 ORIGIN_NOT_ALLOWED`). No state-changing endpoint uses GET, with the necessary exception of the OAuth entry points, which are protected by their own state parameter.

## 5. Authorization

- `requireAuth` middleware loads the user from the session or returns `401`.
- Every repository method that reads or writes user-owned data takes `userId` and puts it in the `WHERE` clause. There is no "load by ID, then check owner" pattern.
- A resource that exists but belongs to someone else returns `404`.
- Integration tests create two users and assert that each endpoint refuses the other user's IDs.

## 6. Development topology

Vite serves the SPA on port 5173 and proxies `/api` and `/auth` to the API on port 4000, so the browser talks to one origin. Google's redirect goes to `http://localhost:4000/auth/google/callback`; cookies are scoped by host, not port, so the session cookie set there is sent on proxied requests from 5173.

## 7. Google Cloud setup (for the README)

1. Create a project and configure the OAuth consent screen (External, Testing), adding your Google account as a test user.
2. Create an OAuth client of type "Web application".
3. Authorized redirect URI: `http://localhost:4000/auth/google/callback`.
4. Put the client ID and secret in `.env` as `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET`; set `GOOGLE_CALLBACK_URL` to the redirect URI.

## 8. Testing

- Unit and integration tests drive the real callback handler against a local stub of Google's token endpoint and a locally signed ID token, covering: wrong state, missing verifier, wrong audience, wrong nonce, expired token, unverified email, first login, repeat login.
- Browser end-to-end tests need a session without a Google account. A `POST /auth/test-login` route exists only when `NODE_ENV=test` and `E2E_AUTH_BYPASS_SECRET` is set, and requires that secret. The server refuses to start in production if the variable is present.
- The real Google round trip is verified by hand and recorded in [QA_CHECKLIST.md](QA_CHECKLIST.md). It is not reported as working until that has been done.

## 9. Login screen and the Figma

The Figma login card also shows email and password fields. The brief requires only Google login. The recommendation in [PRD.md](PRD.md#17-open-questions) (OQ-1) is to ship Google only and omit those fields.

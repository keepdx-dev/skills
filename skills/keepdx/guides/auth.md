# Authentication

Two modes, one rule: **never mix them in the same request**.

| Mode           | When                                  | Header             | `credentials` | SDK entry                     |
| -------------- | ------------------------------------- | ------------------ | ------------- | ----------------------------- |
| Session cookie | Browser SPA logged in via Better Auth | (cookie automatic) | `"include"`   | `keepdx` singleton            |
| API key        | Server-to-server, CLI, headless       | `x-api-key: <key>` | `"omit"`      | `createKeepDXWithApiKey(key)` |
| OAuth (PKCE)   | Custom-domain apps (CNAME)            | (cookie automatic) | `"include"`   | `loginWithKeepdx` + `handleOAuthCallback` |

## Mode 1: session cookie

The user logs in through `/api/auth/sign-in/*`, Better Auth sets an HttpOnly cookie, and every subsequent keepdx call rides on it.

```ts
import { keepdx, auth } from "@keepdx/sdk";

// All resource methods just work; auth is transparent.
const { items } = await keepdx.datasets.listRecords(datasetId);

// Reading the current session
const session = await auth.getAuthSession(); // null if not logged in
if (session?.user?.id) {
  /* logged in */
}
```

CORS: the keepdx API must allow the consumer origin (`CORS_ORIGINS` env on the server). Cookies require `Access-Control-Allow-Credentials: true` + a concrete origin, not `*` — handled server-side already.

### Email verification-code sign-in (passwordless)

The console's default sign-in is an email one-time code. An email that has never
signed in automatically gets an account plus its default workspace on first
verification, so there is no separate registration step. The SDK exposes the same
two calls:

```ts
import { auth } from "@keepdx/sdk";

const { resendAfter } = await auth.sendEmailCode("you@example.com");
// Show a countdown for `resendAfter` seconds, then collect the code.
await auth.signInWithEmailCode("you@example.com", code);
// The session cookie is set; keep using the `auth` / `keepdx` singletons.
```

Password sign-in has been removed. There are exactly two sign-in methods:
**email verification code** (default; first verification creates the account) and
**passkeys** (add one from the Passkeys page after signing in, then sign in with a
single click and no email).

## Mode 2: API key

For server-to-server, CLI, or any non-browser caller.

```ts
import { createKeepDXWithApiKey, KeepDXApiError } from "@keepdx/sdk";

const keepdx = createKeepDXWithApiKey(process.env.KEEPDX_API_KEY!);

try {
  const { items } = await keepdx.datasets.listRecords(datasetId);
  // ...
} catch (e) {
  if (e instanceof KeepDXApiError && e.status === 401) {
    // key invalid or revoked
  } else throw e;
}
```

The factory does three things for you:

1. Uses the default production endpoint (`https://console.keepdx.com`)
2. Sets `credentials: "omit"` so no stray browser cookie collides with the key
3. Injects `x-api-key` on every fetch (resource API or raw `fetchJson`)

Returned `keepdx` is independent — you can hold multiple instances if your service rotates between several keys.

### Multiple keys

```ts
const reader = createKeepDXWithApiKey(process.env.READ_KEY!);
const writer = createKeepDXWithApiKey(process.env.WRITE_KEY!);

const { items } = await reader.datasets.listRecords(datasetId);
await writer.datasets.createRecord(datasetId, { schemaVersionId: svId, data: items[0]?.data });
```

## Mode 3: OAuth — Sign in with keepdx (custom domains)

For apps deployed on the customer's own domain (CNAME to keepdx). Credentials are only ever entered on the keepdx login page; the custom domain only handles a one-time authorization code. Flow: OAuth 2.0 Authorization Code + PKCE.

```ts
// 1. Protected route: not logged in → start OAuth login
import { loginWithKeepdx } from "@keepdx/sdk";

await loginWithKeepdx({
  clientId: "oac_...", // from the keepdx console app page
  redirectUri: "https://customer.com/oauth/callback",
});
```

```tsx
// 2. /oauth/callback route: exchange code for session cookie
import { handleOAuthCallback } from "@keepdx/sdk";

useEffect(() => {
  handleOAuthCallback().then((ok) => navigate(ok ? "/" : "/login", { replace: true }));
}, []);
```

- `loginWithKeepdx` stores the PKCE verifier + state in sessionStorage, then redirects to the keepdx authorize endpoint. Users already logged in to keepdx are redirected straight back (no consent page).
- `handleOAuthCallback` validates `state`, POSTs the PKCE exchange to the **same-origin** `/api/auth/oauth/token` (apphost proxies it), and the HttpOnly session cookie is set on the custom domain.
- **authorize and token must hit the same keepdx-server instance** (the code lives in process memory). Never point `baseUrl` at a remote console while the same-origin token exchange goes to a different server — the exchange fails with `invalid_grant`.
- Loop protection: a failed callback records a marker; check `oauthRecentlyFailed(60_000)` in the auth guard and show an error instead of re-invoking `loginWithKeepdx` (prevents infinite redirect loops).
- After login, all API calls must be same-origin — see `custom-domain.md`.
- Login ≠ data access: RLS / app membership still governs what the user can read/write.

## Managing API keys programmatically

`authApiKey` gives list / create / get / update / delete for keys. These admin endpoints **require** a logged-in session (cookie), not another API key:

```ts
import { authApiKey } from "@keepdx/sdk";

const response = await authApiKey.createApiKey({
  name: "ci-bot",
  permissions: { datasets: ["read", "write"] },
});
console.log("Save this — only shown once:", response.key);
console.log("DB record:", response);
```

`authApiKey.getAuthSessionWithApiKey(key)` exchanges a key for a session payload — niche, prefer the header flow.

## Common mistakes

| Symptom                               | Cause                                                                        | Fix                                                                                    |
| ------------------------------------- | ---------------------------------------------------------------------------- | -------------------------------------------------------------------------------------- |
| `401 unauthorized` from API key       | sent both cookie and `x-api-key`                                             | use `createKeepDXWithApiKey` (forces `omit`)                                           |
| `CORS error` on first call            | server `CORS_ORIGINS` missing your origin                                    | add the consumer origin to `CORS_ORIGINS` on the server                                |
| `Random 403 on writes`                | session cookie present but user has no RLS access to that dataset            | check `app.recordWritePolicy` + dataset RLS — not a client bug                         |

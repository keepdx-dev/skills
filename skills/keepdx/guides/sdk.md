# @keepdx/sdk

A typed JSON client for the keepdx backend. Two mount paths:

| Prefix      | What it serves                                                                                            |
| ----------- | --------------------------------------------------------------------------------------------------------- |
| `/api`      | apps · datasets · records · fields · schema versions · members · workflow rules · user devices · files     |
| `/api/auth` | sessions · organizations · members · API keys                                                              |

The SDK is **transport-only** — no caching, no retry, no auth state. Bring your own state
container (React context, Zustand, etc).

## Install

```bash
bun add @keepdx/sdk       # bun
npm install @keepdx/sdk   # npm
pnpm add @keepdx/sdk      # pnpm
```

Requires a runtime with global `fetch` and `Headers` (Bun, Node ≥ 18, modern browsers).

## Entry points

Two layers cover almost everything:

| Layer                    | Import                                                 | When                                                    |
| ------------------------ | ------------------------------------------------------ | ------------------------------------------------------- |
| **Default singleton**    | `import { keepdx } from "@keepdx/sdk"`                 | Browser app with a cookie session, zero config          |
| **API-key factory**      | `import { createKeepDXWithApiKey } from "@keepdx/sdk"` | Server-to-server, CLI, jobs, webhooks                   |

Both default to `https://console.keepdx.com`. There is no failover or probing.

## Quick start: browser (cookie session)

```ts
import { keepdx, KeepDXApiError } from "@keepdx/sdk";

interface OrderData {
  title: string;
  qty: number;
}

// Resolve datasetId / schemaVersionId out of band
// (listApps -> listDatasets -> listSchemaVersions, then cache them).
const { items } = await keepdx.datasets.listRecords<OrderData>(datasetId);
// items[0].data.title -> string

const record = await keepdx.datasets.createRecord<OrderData>(datasetId, {
  schemaVersionId: svId,
  data: { title: "hello", qty: 3 },
});

await keepdx.datasets.patchRecord<OrderData>(datasetId, record.id, { data: { qty: 4 } }, record.revision);
await keepdx.datasets.deleteRecord(datasetId, record.id, record.revision);

try {
  await keepdx.datasets.getRecord<OrderData>(datasetId, "missing");
} catch (e) {
  if (e instanceof KeepDXApiError && e.status === 404) {
    // not found
  } else throw e;
}
```

The default instance uses `credentials: "include"`, so the Better Auth session cookie set
after login rides every request.

## Quick start: server-to-server (API key)

```ts
import { createKeepDXWithApiKey, KeepDXApiError } from "@keepdx/sdk";

const keepdx = createKeepDXWithApiKey(process.env.KEEPDX_API_KEY!);

const { items } = await keepdx.datasets.listRecords(datasetId);
const record = await keepdx.datasets.createRecord(datasetId, {
  schemaVersionId: svId,
  data: { title: "from-server", qty: 1 },
});
```

`createKeepDXWithApiKey` sets `credentials: "omit"` and injects `x-api-key` on every call.
The returned client has the same shape as the default singleton.

## Apps across organizations

`GET /api/apps` is scoped to one organization (`X-Tenant-Id`). For an app center that must
show every app the user can see — including apps shared via `appMember` — use the flat
endpoint:

```ts
// PageParams + optional q (matches code / meta.title / org slug / org name)
const { items } = await keepdx.apps.listAll({ pageSize: 100, q: "shop" });
// items[i].organizationId / orgSlug / orgName / siteUrl are included

// Delete an app and all of its data. Requires org owner/admin. The app is also removed
// from any sandbox that references it; sandboxes left empty are cleaned up.
// Platform-managed repos are deleted too; external repos are kept.
const { repoDeleted, repoDeleteError } = await keepdx.apps.delete(appId);
```

Visibility is enforced by RLS: org owners/admins see all apps in their orgs; regular members
only apps where they are `appMember`. Pass `items[i].organizationId` as `X-Tenant-Id` (or
select it as the active org) before calling org-scoped endpoints.

## Module map

```
@keepdx/sdk
│
├── keepdx                          # default singleton (cookie session)
├── auth                            # session API singleton
├── authApiKey                      # API-key management (admin endpoints, session required)
├── createKeepDXWithApiKey(key)     # server-to-server factory
├── destroyDefaultClients()         # no-op; safe for teardown symmetry
│
├── createApiClient(config)         # low-level HTTP factory
├── createKeepDXResourceApi(c)      # wrap any client with the typed /api surface
├── createAuthSessionApi(c)         # same, for /api/auth
├── createAuthApiKeyApi(c)          # same, for API-key admin
│
├── buildKeepDXApiClientConfig      # build ApiClientConfig
├── buildAuthApiClientConfig        # same, for auth
├── getDefaultKeepDXApiClientConfig # config powering `keepdx`
├── defaultKeepDXSiteRoot           # production site root
├── DEFAULT_KEEPDX_SITE_ROOT        # https://console.keepdx.com
├── KEEPDX_API_PREFIX = "/api"
├── AUTH_API_PREFIX = "/api/auth"
│
├── apiKeyAuthHeaders(key)          # -> { "x-api-key": key }
├── AUTH_API_KEY_HEADER             # "x-api-key"
│
└── KeepDXApiError                  # thrown on non-2xx
```

The resource API is `keepdx.orgs / .apps / .datasets / .files / .userDevices`, mirroring the
OpenAPI segmentation.

## Guides

| File                            | When to read |
| ------------------------------- | ------------ |
| `auth.md`                       | Session cookie vs. API key; managing keys with `createAuthApiKeyApi` |
| `records-crud.md`               | `datasets.{list,get,create,patch,delete}Record` — payload shape and common 4xx pitfalls |
| `schema.md`                     | Schema lifecycle (draft → pending → published), field CRUD, diff and publish with migration plan |
| `storage-patterns.md`           | How to model variable-shape data before designing a dataset |
| `custom-domain.md`              | `apps.{setCustomDomain,verifyCustomDomain,checkCustomDomainCert}` |
| `errors.md`                     | `KeepDXApiError` fields; 401 / 403 / 404 / 422 handling |

For task-oriented CLI equivalents, see `cli-schema.md`, `cli-records.md`, and `cli-query.md`.

## Examples

| File                          | Stack |
| ----------------------------- | ----- |
| `examples/node-cli-crud.ts`   | Bun / Node — full CRUD round-trip with `createKeepDXWithApiKey` |
| `examples/react-records-hook.tsx` | React — `useEffect` + default `keepdx` + `KeepDXApiError` handling |
| `examples/ai-chat-conversations.ts` | Chat conversations as one record each, messages in a json field |

## Critical rules

1. **Prefer the default `keepdx` import.** Build a low-level client only for custom
   transport needs.
2. **API-key flows go through `createKeepDXWithApiKey`.** It enforces `credentials: "omit"`
   and header injection — do not mix cookie and key by hand.
3. **Branch on `KeepDXApiError.code` when it exists; use `status` for coarse classes.**
   `code` is the stable contract (e.g. `PRECONDITION_REQUIRED`, `RECORD_CONFLICT`);
   `traceId` is for support and `keepdx usage exceptions --trace <id>`. Distinguish
   401/403 (auth) from 404 (missing) from 5xx (retry-worthy) by status.
4. **Resource methods do not accept per-request `init`.** Auth is configured on the client,
   not on the call.
5. **`destroyDefaultClients()` is a no-op.** Safe to call during hot reload or test cleanup,
   never required.
6. **Count via `countRecords()` or `listRecords().pagination.total`** — both read the
   trigger-maintained `dataset.recordCount` column instead of a full-table `COUNT(*)`.
# Deploying a Vite frontend

`@keepdx/vite-plugin-deploy` publishes Vite build artifacts to keepdx static hosting. After
`vite build` it scans artifacts, creates a draft version, uploads to S3 via presigned URLs,
and activates the version.

## Install

```bash
bun add @keepdx/vite-plugin-deploy       # bun
npm install @keepdx/vite-plugin-deploy   # npm
pnpm add @keepdx/vite-plugin-deploy      # pnpm
```

Requires Vite ≥ 5.0 and a runtime with global `fetch`.

## Connect an existing project

From the app detail page, or run this in the project root:

```sh
curl -fsSL https://get.keepdx.com/install.sh | sh
keepdx auth login
keepdx setup --project <orgSlug>/<appCode>
```

The organization is required because app codes are only unique within an organization.
`keepdx setup` writes `keepdx.json`, installs `@keepdx/sdk` and
`@keepdx/vite-plugin-deploy`, and prints the Vite config snippet.

## Project file: keepdx.json

The plugin and the CLI read `keepdx.json` from the project root (walking up parent
directories). It is the single source of truth for app identity and is committed to git:

```json
{
  "tenant": "019e7bea-…",
  "app": "019f1763-…"
}
```

- `app` — app id (UUID or code). Used when `appId` is not passed. The UUID doubles as the
  OAuth `client_id`, injected as `VITE_KEEPDX_APP_ID`.
- Secrets (the deploy API key) stay in `.env` or the environment — **never** in `keepdx.json`.

## Quick start: Vite plugin

```ts
// vite.config.ts
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";
import { deployPlugin, keepdxApp } from "@keepdx/vite-plugin-deploy";

export default defineConfig({
  plugins: [
    react(),
    // Reads keepdx.json, injects VITE_KEEPDX_APP_ID,
    // and proxies /api to the production console in dev.
    keepdxApp(),
    deployPlugin({
      apiKey: process.env.KEEPDX_API_KEY!,
      // appId omitted: read from keepdx.json
    }),
  ],
});
```

```bash
KEEPDX_API_KEY=your-api-key vite build
```

The API base defaults to `https://console.keepdx.com/api`.

## keepdxApp()

Reads `keepdx.json` and wires the app into Vite:

- Injects the app id as `import.meta.env.VITE_KEEPDX_APP_ID` (an explicit `.env` value wins).
  App code keeps reading `import.meta.env.*` unchanged. The UUID is used as the OAuth
  `client_id` for `loginWithKeepdx`.
- Dev only: proxies `/api` to the production console so the same-origin cookie session works.

## Quick start: programmatic

```ts
import { deploy } from "@keepdx/vite-plugin-deploy";

const result = await deploy({
  appId: "my-app",
  apiKey: process.env.KEEPDX_API_KEY!,
  outDir: "dist",
  autoActivate: true,
});
// { versionId, version, status: "published" }
```

## DeployOptions

| Parameter      | Type               | Req. | Default           | Description                                        |
| -------------- | ------------------ | ---- | ----------------- | -------------------------------------------------- |
| `appId`        | `string`           |      | keepdx.json `app` | App UUID or code                                   |
| `apiKey`       | `string`           | ✓    | -                 | `x-api-key` authentication                         |
| `apiBase`      | `string`           |      | production        | API base URL                                       |
| `outDir`       | `string`           |      | `dist`            | Build output directory                             |
| `autoActivate` | `boolean`          |      | `true`            | Activate after upload                              |
| `enabled`      | `boolean`          |      | `true`            | Set `false` to skip entirely                       |
| `mode`         | `string \| RegExp` |      | `"production"`    | Deploy only in this build mode                     |
| `dryRun`       | `boolean`          |      | `false`           | Validate file collection without uploading         |
| `verbose`      | `boolean`          |      | `false`           | Verbose fetch logging (TLS/DNS diagnostics)        |

## Publish flow

### Site page manifest

Import `keepdxSite` before `deployPlugin` to build the site module entry in the same Vite build:

```ts
import { deployPlugin, keepdxSite } from "@keepdx/vite-plugin-deploy";

keepdxSite({
  pages: [{ key: "home", title: "Home", path: "/home" }],
});
```

It builds `src/site.tsx` (entry exporting `mountPage`), collects its CSS, writes `dist/keepdx.site.json`, and the deploy plugin submits it as `meta.site`.

1. **Scan artifacts** — reads Vite `build.outDir` (default `dist`) and collects path / MIME /
   size recursively. If `dist/keepdx.site.json` exists, it is attached as the version's site page
   manifest so the app's pages can be selected in a site menu.
2. **Create draft** — `POST /api/app-versions` with `version` + `files[]`. The API returns the
   draft `version` object plus a presigned `uploadUrl` per file and an `s3Prefix`.
3. **Upload to S3** — one `PUT` per file to the presigned URL, bypassing the keepdx API. Any
   failure aborts; the version stays in draft.
4. **Activate** — `POST /api/app-versions/:id/activate` demotes the old published version,
   promotes the current one, and updates `app.currentVersionId` atomically. The apphost reads
   the new version on the next request; no restart.

## Version management

Requires `x-api-key` + `x-app-id` request headers:

- List: `GET /api/app-versions` -> `items[].isCurrent` marks the live version
- Activate: `POST /api/app-versions/:id/activate`
- Roll back: `POST /api/app-versions/:id/rollback` (seconds; only flips the DB pointer, S3
  files are untouched)
- Delete: `DELETE /api/app-versions/:id` (only draft / superseded versions)

## FAQ

- **How fast is activation?** Instant. The pointer switch is atomic and the apphost has no
  cache delay.
- **What if an upload fails?** Files upload serially; the first failure aborts and the version
  stays in draft. Bump the version and republish, or delete the draft and retry.
- **What if the version already exists (409)?** If it is a `draft` (a leftover from a failed
  publish), the plugin deletes and recreates it automatically, so retries are idempotent. If
  it is `published` or `superseded`, the deploy fails: bump `version` in `package.json` and
  rebuild. A published version is never auto-overwritten.
- **Is `index.html` cached?** No — the apphost sets `no-cache` on it; hashed assets get
  `public, max-age=31536000, immutable`.
- **Can multiple apps share one API key?** Yes. The key is bound to the user, not the app;
  RLS scopes it to the user's org, and `x-app-id` selects the app.

## Critical rules

1. **`vite build` is a publish.** The plugin runs in the `closeBundle` hook; `enabled: false`,
   a `mode` mismatch, or `dryRun: true` skips or dry-runs it.
2. **Roll back through the API, never by touching S3.** Old files are retained for
   second-level rollback — do not delete S3 prefixes by hand.
3. **The version must be semver.** It is read from `package.json` and must match semver or the
   API rejects it.
# keepdx skills

Agent skills for [keepdx](https://console.keepdx.com). **Generated from the keepdx source
tree — do not edit this repository by hand.** Source of truth: `skills/keepdx/`.

## Install

```bash
npx skills add keepdx-dev/skills --skill keepdx
```

This installs one skill that covers three surfaces:

| Surface | Use it for |
| --- | --- |
| `keepdx` CLI | apps, datasets, schema versions, fields, records, SQL, feedback |
| `@keepdx/sdk` | calling keepdx from TypeScript app code |
| `@keepdx/vite-plugin-deploy` | publishing Vite builds and managing versions |

## Prerequisite

```bash
curl -fsSL https://code.inc.keepdx.com/keepdx/core/raw/branch/main/go/keepdx-cli/install.sh | sh
keepdx auth login
```

The login flow must be completed by the user in a browser (or with the printed device code).
Never paste an API key into an agent conversation, and never commit one to `keepdx.json`.

## Machine-readable API contract

`openapi/keepdx.json` is the OpenAPI snapshot for the keepdx API.

## Version

- CLI: `0.0.59`
- Source commit: `3973109d`

Generated files are deterministic: the same source produces the same content.

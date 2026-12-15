# keepdx CLI — overview

`keepdx` is the command-line tool for apps, datasets, schema versions, fields, and records.
It talks to the keepdx API and is the primary way to inspect and fix data during development.

## Prerequisites

- Auth: `keepdx auth login` (opens the console and mints a key from the browser session).
  For CI, pass `keepdx auth login --api-key <key>` or set `KEEPDX_API_KEY`.
- App: resolved from `--app <code|id>`, `$KEEPDX_APP`, or `keepdx.json` in the working
  directory (or a parent). See [App resolution](#app-resolution-order) below.

Check the current state:

```bash
keepdx config show        # connection settings
keepdx auth status        # key stored and accepted by the API
keepdx auth whoami        # which user the key resolves to
keepdx app get            # the app this directory resolves to
```

## Command tree

```
keepdx
├── setup --project <orgSlug|orgId>/<appCode> [--no-install]
├── init --app <code|id> [--tenant <orgId>] [--force]
├── app
│   ├── list [--tenant-id <orgId>] [--page N] [--page-size N]
│   ├── get
│   ├── create --code <code> [--tenant-id <orgId>] [--public-read] [--meta '{}']
│   └── domain
│       ├── set <domain>
│       ├── unset
│       ├── verify
│       └── check
├── datasets (alias: ds)
│   ├── list [--page N] [--page-size N]
│   ├── get <dataset-id>
│   ├── create --code <code> [--public-read] [--write-policy creator_own|members_all] [--meta '{}']
│   ├── publish <dataset-id> --schema-version-id <svId> [--migration '{"defaults":{...}}']
│   ├── schema-versions (alias: sv)
│   │   ├── list <dataset-id>
│   │   ├── create <dataset-id> [--clone-from <svId>] [--parent-version-id <id>] [--meta '{}']
│   │   ├── submit <dataset-id> <schema-version-id>
│   │   ├── withdraw <dataset-id> <schema-version-id>   # pending_publish -> draft
│   │   └── delete <dataset-id> <schema-version-id> (alias: rm)   # draft / pending_publish only
│   ├── fields (alias: f)
│   │   ├── list <dataset-id> [--schema-version-id <svId>]
│   │   ├── add <schema-version-id> --code <code> --type <type> [--label "<name>"] [--required] [--ui-type <hint>] [--order N] [--default '<json>'] [--constraints '<json>']
│   │   ├── update <field-id> [--code <new>] [--type <type>] [--label "<name>"] [--required] [--ui-type <hint>] [--order N] [--default '<json>'] [--constraints '<json>']
│   │   └── delete <field-id> (alias: rm)
│   ├── query <dataset-id> --sql '<SQL>' [--limit N] [--timeout N] [--work-mem 128MB] [--describe]
│   ├── index
│   │   └── create <dataset-id> --field <fieldCode>   # create a partial expression index
│   └── records (alias: r, record)
│       ├── list <dataset-id> [--page N] [--page-size N] [--filter field:op:value (repeatable)] [--or-filter field:op:value (repeatable)] [--sort field:dir (repeatable)]
│       ├── aggregate <dataset-id> --select fn[:field[:alias]] (repeatable) [--filter field:op:value (repeatable)] [--or-filter ...] [--group-by field (repeatable)] [--limit N]
│       ├── get <dataset-id> <record-id>
│       ├── create <dataset-id> --data '{"field":"value"}'
│       ├── patch <dataset-id> <record-id> --data '{"field":"newValue"}'
│       ├── delete <dataset-id> <record-id>
│       └── import <dataset-id> --file <path>  # JSON array or NDJSON, split into 500-record batches
├── channels (alias: channel, notification-channels)
│   ├── list [--page N] [--page-size N]
│   ├── create --name <name> --kind webhook|apns [--url <https>] [--headers '{}'] [--config '{}'] [--enabled=false]
│   ├── patch <channel-id> [--name ...] [--url ...] [--headers '{}'] [--config '{}'] [--enabled=false]
│   └── delete <channel-id>
├── workflows (alias: workflow, workflow-rules, rules)
│   ├── list <dataset-id> [--page N] [--page-size N]
│   ├── create <dataset-id> --name ... --template ... --channel <id> [--channel <id2>] [--evaluation event|time] [--trigger insert|update|both] [--aggregation none|window|day|query] [--aggregation-count N] [--aggregation-window-seconds N] [--aggregation-timezone Asia/Shanghai] [--condition-json '{}'|@file] [--query-json '{}'|@file] [--schedule-json '{}'|@file] [--content-type text/plain] [--enabled=false]
│   ├── patch <dataset-id> <rule-id> [same field flags]
│   └── delete <dataset-id> <rule-id>
├── usage
│   ├── triage [--window 24h|7d|30d] [--limit N]
│   └── exceptions [--window ...] [--source api|browser] [--code ...] [--kind ...] [--id ...] [--trace ...] [--session ...] [--limit N] [--page N]
├── config
│   ├── set <key> <value>
│   ├── get <key>
│   ├── show
│   ├── unset <key>
│   ├── list
│   ├── path
│   └── edit
├── auth
│   ├── login [--api-key <key>] [--device] [--no-browser] [--verify=false]
│   ├── logout
│   ├── status
│   └── whoami
├── query --datasets "alias=code,..." --sql '<SQL>' [--limit N] [--timeout N] [--work-mem 128MB] [--describe]
├── feedback (alias: fb)
│   ├── submit [--title "..."] [--area listRecords|schema|CLI|query|performance|docs|other] [--severity bug|enhancement|normal|critical] [--description '...'|@file|@-] [--repro '...'|@file|@-]
│   ├── list [--status open|in_progress|resolved|wontfix] [--area ...] [--page N] [--page-size N]
│   ├── get <feedback-id>
│   └── update <feedback-id> [--status ...] [--resolution '...'|@file|@-]
├── whoami
├── upgrade [--check]
├── version
└── completion [bash|zsh|fish|powershell]
```

`auth login` uses the browser by default. On a headless machine (or without a browser
launcher) it falls back to a device-code flow; `--device` forces that, `--no-browser`
prompts for the key, and `--api-key` / `$KEEPDX_API_KEY` take the key directly.

## Global flags

| Flag                     | Description                                                         |
| ------------------------ | ------------------------------------------------------------------- |
| `--app <code\|id>`, `-a` | Override the app (takes precedence over `$KEEPDX_APP` and `keepdx.json`) |
| `--config <path>`        | Override the config file path                                       |
| `--table`                | Human terminal only — **agents must never pass this**               |
| `--no-border`            | Render a table without a box border (with `--table`)                |
| `--version`, `-v`        | Print version, commit, build date (root command only)               |

## Initialize a project directory

```bash
# Bind this directory to an app (and optionally a tenant)
keepdx init --app myapp --tenant org_123

# Each directory can point at a different app
cd ~/projects/app-a && keepdx init --app app-a --tenant org_aaa
cd ~/projects/app-b && keepdx init --app app-b --tenant org_bbb

# Overwrite an existing keepdx.json
keepdx init --app new-app --force
```

The generated `keepdx.json` carries only app identity, never secrets:

```json
{ "tenant": "019e7bea-…", "app": "019f1763-…" }
```

## Apps

```bash
keepdx app list
keepdx app get
keepdx app create --code myapp --public-read

# Custom domain (bind → DNS TXT/CNAME → verify → check certificate)
keepdx app domain set app.customer.com
keepdx app domain verify
keepdx app domain check
keepdx app domain unset
```

## App resolution order

Commands that need an app resolve it in this order:

1. `--app` flag (code or UUID)
2. `$KEEPDX_APP` environment variable
3. `keepdx.json` in the working directory or a parent (`app` field)
4. Error if none is found

## Tenant resolution order

Commands that need a tenant (organization) resolve it in this order:

1. `--tenant-id` flag
2. `keepdx.json` (`tenant` field)
3. The CLI config (`keepdx config set tenant <orgId>`)

## Notification channels and workflow rules

Channels are app-scoped. The app is resolved from `--app`, `$KEEPDX_APP`, or `keepdx.json`.

```bash
# Webhook (for example, a WeCom group robot)
keepdx channels create \
  --name "family" \
  --kind webhook \
  --url "https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=..."

keepdx channels list
keepdx channels patch <channel-id> --enabled=false
keepdx channels delete <channel-id>
```

Only app admins / org owners can create, patch, or delete channels. Non-admin members can
list, but receive a masked URL and no webhook headers.

Workflow rules are dataset-scoped:

```bash
keepdx workflows list <dataset-id>

# Event rule: fire on every new matching record
keepdx workflows create <dataset-id> \
  --name "new order" \
  --trigger insert \
  --template "New order: {{data.title}}" \
  --channel <channel-id>

# Day aggregate: sum(amount_ml) for today, once when it reaches 800
keepdx workflows create <dataset-id> \
  --name "milk total" \
  --aggregation query \
  --query-json '{"metric":"sum","field":"amount_ml","op":"gte","value":800,"window":{"kind":"day","field":"fed_at"},"filter":{"all":[{"path":"kind","op":"ne","value":"water"}]}}' \
  --template "Today: {{query.value}}ml ({{query.rows}} feeds)" \
  --channel <channel-id>

# Scheduled reminder: 4 hours since the last feed
keepdx workflows create <dataset-id> \
  --name "time to feed" \
  --evaluation time \
  --schedule-json '{"mode":"since_last","field":"fed_at","intervalSeconds":14400,"repeatSeconds":0}' \
  --template "Last feed {{schedule.lastAt}}, {{schedule.elapsed}} ago" \
  --channel <channel-id>
```

Use `--query-json @query.json`, `--schedule-json @file`, or `--condition-json @file` for
large payloads. Output is JSON by default; agents must never pass `--table`. Rules fire from record changes
or the scheduler; there is no direct "send now" API.

## Feedback

`keepdx feedback` submits structured bug reports / feature requests to the keepdx team.
Feedback is stored server-side and visible to authenticated users.

```bash
keepdx feedback submit \
  --title "sum(aggregate field) takes 2s cold" \
  --area listRecords \
  --severity bug \
  --description "Small dataset (1779 rows) but sum(paid_amount_cents) needs 2s." \
  --repro "keepdx datasets records aggregate <ds> --select sum:paid_amount_cents"

keepdx feedback submit --title "lookup filter" --area schema --description @issue.md
echo "description" | keepdx feedback submit --title "..." --area CLI --description @-

keepdx feedback list
keepdx feedback list --status open --area listRecords
keepdx feedback get <feedback-id>
keepdx feedback update <feedback-id> --status resolved --resolution "Fixed in commit abc123"
```

`--description` and `--repro` accept inline text, `@file` (markdown), or `@-` (stdin).
`--area`: `listRecords` / `schema` / `CLI` / `query` / `performance` / `docs` / `other`.
`--severity`: `bug` / `enhancement` / `normal` (default) / `critical`.

## Error handling

On failure the CLI exits non-zero and writes a JSON error to stderr by default
(`{"error":"HTTP <status>: <body>"}`); with `--table` it writes the human `keepdx: ...`
line instead. stdout is reserved for data.

## Tips for agent use

- **Never pass `--table`.** JSON is the default and the only output an agent may parse;
  `--table` is for humans at a terminal.
- Check whether a field exists:
  `keepdx datasets fields list <ds> | jq '.[] | select(.fieldCode == "<code>")'`
- Get the published schema version id:
  `keepdx datasets schema-versions list <ds> | jq '.[] | select(.status == "published") | .id'`
- Get the draft schema version id:
  `keepdx datasets schema-versions list <ds> | jq '.[] | select(.status == "draft") | .id'`
- A dataset has at most one draft at a time; fields can only be changed on a draft.
- `keepdx datasets query` is for analytics; use `records list` for normal reads.
- For large result sets, use `--limit` and SQL `LIMIT` / `OFFSET`.
- Use `keepdx datasets query <ds> --describe` to discover columns before writing SQL.
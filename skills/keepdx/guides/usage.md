# Usage and exceptions

`keepdx usage` reads the unified exception stream for the current app: failed API requests
(`source=api`) and browser page errors (`source=browser`). Both share one read model, so you
do not need to ask the user to copy an error first.

## Resolve the app

Commands use the same resolution chain as every other CLI command:

```text
--app <code|id>  >  $KEEPDX_APP  >  keepdx.json
```

Inside a keepdx sandbox the CLI also picks up the sandbox project automatically.
The sandbox token is already present in the environment, so `keepdx auth status`
returns `auth: auto` and no login step is required.

Requests are scoped to `$KEEPDX_APP`: the server rejects a sandbox token that
tries to read another app, even in the same organization.

## Triage first (vague requests)

When the user says "something broke" or "there is an error" without details, **do not ask
for a screenshot first**. Run:

```bash
keepdx usage triage
```

It returns a bounded summary:

- `summary`: requests, API errors, page errors, error rate, last error time, current release
- `top`: grouped exceptions (source, code or kind, route, count, last seen, sample id)
- `sessions`: recent page sessions that contain both API and page errors
- `coverage`: `api+browser`

Then:

1. Pick the top group and drill down with `--code`, `--kind`, `--trace` or `--id`.
2. Read the code and fix the root cause.
3. After the deploy, run `keepdx usage exceptions --window 1h` and confirm the group stops
   growing.

If `top` is empty, say so precisely: there were no API or page exceptions in the window.
Do not claim "nothing is wrong". Ask which page/action the user saw, and check whether the
error is a blank page or a JS error.

## List recent exceptions

```bash
keepdx usage exceptions                       # current app, last 24h, 20 rows
keepdx usage exceptions --window 7d
keepdx usage exceptions --source browser
keepdx usage exceptions --code PRECONDITION_REQUIRED
keepdx usage exceptions --trace 4bf92f3577b34da6a3ce929d0e0e4736
keepdx usage exceptions --session <session-id>
keepdx usage exceptions --id <exception-id>
keepdx usage exceptions
```

Output is JSON by default. **Never pass `--table` in an agent workflow** — it is only for
humans reading a terminal. `--table` is not a fallback if JSON looks hard to parse; use
`jq` / field selection instead.

## What the fields mean

| Field | Meaning |
| --- | --- |
| `id` | Unified handle. Copy this to fetch one exception. |
| `source` | `api` or `browser`. |
| `traceId` | Real distributed trace for API errors. Browser errors may carry the most recent API trace as a related hint (15s window). |
| `sessionId` | Page session id (`kx_sid`). API and page errors in the same session share it. |
| `code` | API error code (e.g. `PRECONDITION_REQUIRED`). Stable, `UPPER_SNAKE`. |
| `kind` | Page error kind: `js_error`, `unhandled_rejection`, `react_error`, `resource_error`, `chunk_load_error`. |
| `cause` / `fix` | Human guidance for API codes that have it. |
| `message` / `stack` / `componentStack` | Page error details. Stacks are truncated and redacted; there is no request body. |
| `release` | Frontend build that produced the exception. |

## Coverage

- API exceptions come from the server middleware: 4xx/5xx only, no request or response body.
- Page exceptions come from the injected analytics script and the React error boundary:
  message, truncated stack, component stack, route and release.
- Network failures that never reach the server, and console-only logs, are not captured.

## Common mistakes

- Do not match page errors by `traceId` only. Use `id` or `sessionId`; browser errors do not
  have a server trace of their own.
- Do not assume a zero result means the app is healthy. The coverage line in `triage` tells
  you which sources were checked.
- Do not paste an entire stack into the prompt. Pass `--id` or `--session` and let the CLI
  fetch it.

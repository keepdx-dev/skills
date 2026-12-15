# Custom domains (CNAME onboarding + HTTPS certificate)

An app can be served from a business-owned domain (e.g. `app.customer.com`) via CNAME,
with "Sign in with keepdx" working same-domain. The customer never grants DNS write
access — ownership is proven with a TXT record, and the HTTPS certificate is issued
automatically by the edge (Let's Encrypt HTTP-01) once the domain points at keepdx.

## Flow

1. **Bind** the domain to the app.
2. Customer adds two DNS records (their own DNS provider):
   - `_keepdx-verify.<domain>` TXT `keepdx-verify=<appId>` (ownership proof)
   - `<domain>` CNAME → their keepdx-provided app domain (traffic entry)
3. **Verify** — keepdx checks the TXT record; on success the domain goes live and the
   edge starts serving it (certificate issuance begins automatically).
4. **Check the certificate** — manual on-demand probe; issuance usually finishes within
   30 seconds to 2 minutes after verification, provided the CNAME is live and port 80
   reaches the edge.

## CLI

The app comes from `--app <code|id>`, `$KEEPDX_APP`, or `keepdx.json`.

```bash
keepdx app domain set app.customer.com   # bind / rebind (resets verification)
keepdx app domain verify                 # check the _keepdx-verify TXT record
keepdx app domain check                  # probe the HTTPS certificate on demand
keepdx app domain unset                  # unbind
```

JSON output is the default; add `--table` for a human-readable view. The returned app
object contains the same custom-domain fields listed below.

## Console UI

In the user console, open the app → Settings → Custom domain. Enter the domain, bind it,
add the TXT and CNAME records shown there, click "Verify DNS", then optionally
"Check certificate". The app overview also shows the bound domain and certificate status.

## SDK methods

```ts
import { keepdx } from "@keepdx/sdk";

// Bind / rebind (pass domain) or unbind (pass "")
const app = await keepdx.apps.setCustomDomain(appId, "app.customer.com");

// DNS TXT ownership verification (must be called after bind)
const verified = await keepdx.apps.verifyCustomDomain(appId);

// Manual HTTPS certificate probe (TLS handshake against the domain)
const checked = await keepdx.apps.checkCustomDomainCert(appId);
```

All three return `KeepDXAppRow`. Unbinding or rebinding resets verification and clears
certificate probe results.

## Certificate status fields on `KeepDXAppRow`

| Field                        | Meaning                                                                        |
| ---------------------------- | ------------------------------------------------------------------------------ |
| `customDomain`               | Bound domain (absent when unbound)                                             |
| `customDomainVerifiedAt`     | DNS TXT verification time (absent until verified)                              |
| `customDomainCertStatus`     | Last probe result: `issued` \| `expiring` \| `expired` \| `mismatch` \| `error` (absent = never probed) |
| `customDomainCertNotAfter`   | Expiry of the certificate the edge served at probe time (ISO 8601)             |
| `customDomainCertCheckedAt`  | When the last probe ran (ISO 8601)                                             |
| `customDomainCertError`      | Diagnostic text for `mismatch` / `error`                                       |

Status semantics:

- `issued` — valid certificate matching the domain; renewal is automatic (edge renews
  ~30 days before expiry, no action needed).
- `expiring` — expires within 30 days; auto-renewal should be in flight.
- `expired` — certificate lapsed; usually means renewal was blocked (port 80 closed,
  CNAME removed, etc.). Fix reachability, then probe again.
- `mismatch` — the edge served a certificate that does not match the domain (typically
  the default certificate because issuance has not completed yet). If it persists,
  check that the CNAME is live and port 80 is open.
- `error` — the probe itself failed (connection refused / timeout / DNS not resolving).

Probing is **manual only** — there is no background polling. Call
`checkCustomDomainCert` when you need fresh status (e.g. a "check certificate" button,
or a short polling loop right after `verifyCustomDomain` until status leaves
`mismatch`).

## Common errors

| HTTP | Code                        | Cause                                                        |
| ---- | --------------------------- | ------------------------------------------------------------ |
| 422  | `CUSTOM_DOMAIN_FORMAT`      | Invalid domain syntax                                        |
| 422  | `CUSTOM_DOMAIN_RESERVED`    | Tried to bind `keepdx.com` or a subdomain of it              |
| 422  | `CUSTOM_DOMAIN_NOT_SET`     | verify / cert-check called before binding                    |
| 422  | `CUSTOM_DOMAIN_NOT_VERIFIED`| cert-check called before DNS verification                    |
| 422  | `DNS_TXT_NOT_FOUND` / `DNS_TXT_MISMATCH` | Ownership TXT record missing or wrong value     |
| 409  | `CUSTOM_DOMAIN_EXISTS`      | Domain already bound to another app                          |

# Storage patterns

How to model your data on top of keepdx datasets when shape and size vary. Reference cases:

- Conversational AI (1~N rounds, KB~tens of KB per conversation) → **Pattern 1**, see [examples/ai-chat-conversations.ts](../examples/ai-chat-conversations.ts)
- Append-only event logs → **Pattern 3**
- Long-form documents / RAG context → **Pattern 2** or **Pattern 4**

## Keepdx constraints that drive selection

Before picking a model, internalize three current limits of the platform:

| Limit                                     | Implication                                           |
| ----------------------------------------- | ----------------------------------------------------- |
| `listRecords` supports `filter` (field:op:value) | `filter: ["title:like:hello", "amount:gt:10"]` (one repeated query param per entry, AND-combined); op=`like`/`ilike` (both case-insensitive substring), `eq`, `gt`/`gte`/`lt`/`lte` (numeric), `in` (multi-value separated by `\|`, e.g. `code:in:12\|12105`); `total`=`COUNT(*) WHERE` (matches filter, not full dataset) |
| `listRecords` supports `orFilter` (OR group) | `orFilter: ["code:ilike:k", "color_code:ilike:k", "brand_id.name:ilike:k"]` — entries match ANY (one search box across fields), then AND-combined with `filter`; same syntax incl. lookup paths and computed fields; max 8 entries; `total` counts the OR union |
| `listRecords` supports `sort` (field:direction) | `sort: ["amount:desc", "createdAt:asc"]` (repeated params, multi-level); direction=`asc`/`desc` (default desc); system columns or data fields (auto-cast by schema dataType: number→`::numeric`, boolean→`::boolean`) |
| `listRecords` supports lookup + computed fields | filter/sort can target a related dataset through a `dataset_ref` field: `brand_id.name:like:x` / `sort=brand_id.name:asc` (single-value refs only, ≤4 joins per request). Fields of dataType `computed` (constraints.formula, e.g. `qty * price_cents / 100`) are evaluated server-side, appear in responses, and accept numeric filter ops + sort. A dataset_ref field defaults to expanding into `{value, label}` in responses; set `optionsSource.expandLabels: false` to keep the raw UUID string in responses while still enabling lookup filter/sort (non-destructive migration for legacy string foreign keys) |
| `aggregateRecords` (dataset-level aggregates) | `aggregateRecords(ds, { select: [{fn:"sum", field:"total_price"}], filter: ["goods_type:eq:tile"], groupBy: ["status"], limit: 100 })` → `{ items: [{ sum_total_price, ... }], executionMs }`. Global SUM/COUNT/AVG/MIN/MAX with no parent record (dashboards / grouped stats); same visibility + filter syntax as `listRecords`; `select.field` may be a stored number/integer or a computed field (aggregate computed fields are optimized via pre-grouped joins); `count` takes no field (alias it via `{fn:"count", alias:"n"}`); empty match → sum/avg/min/max are `null`, count is 0; `executionMs` helps spot slow aggregates |
| `listRecords` has **no field projection** | All `data` keys returned, including large json blobs  |

`listRecords` covers server-side search + sort + pagination for single datasets, including lookup paths and computed fields. For complex needs (OR/nested/aggregation/arbitrary JOIN), use the `query` endpoint (`POST /datasets/{id}/query`, raw SQL on `records.data->>'field'`).

---

## Pattern 1 — Single record = single entity (default)

**Use when:** one logical unit (a conversation, a document, an order with nested line items, a report) is < ~100 KB and you typically read/write it whole.

**Shape:**

```
dataset:  <entity-plural>
  schema:
    <a few flat metadata fields for listing>
    <one "body" field of dataType: "json"> ← the variable part
```

**Why it works:** PG `jsonb` handles tens-of-KB rows transparently (TOAST kicks in past ~2 KB but is invisible to the API). One `getRecord` returns the complete entity, one `patchRecord` updates it. List-views render from the flat metadata fields and don't need to parse the json blob.

**Schema cheat sheet:**

| Concern                        | Field type                                             |
| ------------------------------ | ------------------------------------------------------ |
| Display name in lists          | `text` / `text_single`                                 |
| Long preview snippet           | `long_text` / `textarea`                               |
| Counts (messages, attachments) | `int` / `number_input`                                 |
| Sort key (last activity)       | `datetime` / `datetime_picker`                         |
| Archive / soft state           | `boolean` / `switch`                                   |
| The variable payload           | `json` / `json_editor`                                 |
| Enum-like tags                 | `text` + index in app code (no server enum constraint) |

**Reference implementation:** [examples/ai-chat-conversations.ts](../examples/ai-chat-conversations.ts).

**Anti-pattern to avoid:** "one record per nested item" (e.g. one record per chat message, one record per line item). Server-side `filter` makes fetching "all messages of conversation X" one request (`filter=conversationId:eq:<id>`), but each nested item still carries full record overhead (system columns, enrichment) and lists paginate at ≤100 per page. Prefer a `json` array field on the parent record unless nested items need their own server-side search/sort.

**When to grow out of it:** any of —

- Total list payload exceeds a few MB (typically: > 500 entities × tens of KB)
- A single entity grows past ~100 KB consistently
- You start needing to fetch only the metadata and skip the json body

→ then go to Pattern 2.

---

## Pattern 2 — Metadata + body across two datasets

**Use when:** Pattern 1 list payload is too heavy, but per-entity reads are still atomic.

**Shape:**

```
dataset:  <entity-plural>           ← always loaded for the list
  schema:
    title, model, lastActivityAt, count, preview, archived, ...
    bodyRecordId (text)             ← reference to a row in the bodies dataset

dataset:  <entity-plural>-bodies    ← loaded only when an entity is opened
  schema:
    body (json)                     ← the heavy payload (messages, content blocks, ...)
```

The relation is by record ID. Store the body record's UUID in a `bodyRecordId` field on the metadata row: create the body first, then patch the metadata row with `bodyRecordId` (passing its current `revision`).

**Trade-offs:**

- ✅ List endpoint is small and fast
- ✅ Open-one is two requests but both targeted by ID (`getRecord` is O(1))
- ❌ Writes touch two datasets — wrap in app-level logic; keepdx has no transactions across datasets
- ❌ Consistency window: metadata and body can diverge if a write fails mid-flight. Always patch body first, then metadata (so metadata's `count` / `lastActivityAt` only advances when body actually persisted)

---

## Pattern 3 — Time-bucketed datasets (append-only logs)

**Use when:** records keep accumulating and are mostly read by recency. Examples: audit logs, AI inference traces, billing events.

**Shape:**

```
dataset:  events-2026q1   ← active for ~3 months, then frozen
dataset:  events-2026q2
dataset:  events-2026q3
...
```

App code routes writes to the current bucket and reads by scanning recent buckets in order. Old buckets become effectively read-only and can be marked `isPublicRead` or moved to a colder backend.

**Trade-offs:**

- ✅ Each dataset stays bounded — list payload predictable
- ✅ Schema can evolve per bucket (newer buckets get new fields without migrating history)
- ❌ App must know which buckets to query for a date range
- ❌ Cross-bucket aggregates require client-side merge

**Bucket sizing rule of thumb:** target ≤ 10k records per bucket. Pick monthly / quarterly / yearly based on write rate.

---

## Pattern 4 — External object storage + dataset metadata

**Use when:** payload exceeds ~1 MB per entity, or contains binary (PDFs, embeddings, full RAG context).

**Shape:**

```
dataset:  documents
  schema:
    title, kind, sizeBytes, contentType, sha256, uploadedAt
    storageKey (text)   ← s3://bucket/path or minio key
```

The `data` field in the dataset record carries only the **pointer + metadata**. The bytes live in S3 / MinIO / R2 / wherever — out of scope of `@keepdx/sdk`.

**Trade-offs:**

- ✅ Unlimited body size, native CDN / streaming
- ✅ Cheap dataset list — pure metadata
- ❌ Two-system orchestration (signed URLs, lifecycle policies, cleanup)
- ❌ Two-system auth (keepdx RLS on metadata, S3 IAM on bytes — keep them aligned)

Most apps never need this until their largest "entity" reliably exceeds 1 MB.

---

## Pattern selection chart

```
            single entity        list cardinality        recommended
            payload size         (# of entities)         pattern
─────────────────────────────────────────────────────────────────────
            < 100 KB             < 500                   1 (single record)
            < 100 KB             500 – 5 000             1 + Pattern 3 buckets
            < 100 KB             > 5 000                 2 or 3
            100 KB – 1 MB        any                     2
            > 1 MB               any                     4
            append-only          any                     3 (time buckets)
```

---

## Schema evolution

**Adding an optional field:** straight ahead. New `draft` version → `createField(..., isRequired: false)` → submit → publish. Existing records aren't migrated — `data[newField]` is `undefined` until you write it.

**Adding a required field:** the `publish` call requires a default in the migration plan for every existing record. See [guides/schema.md](./schema.md) §"Submit then publish".

**Renaming a field:** `fieldCode` is immutable after publish. Change the display name (`meta.fieldLabel`) in place, or create a replacement field and use the field-evolution flow. The old `migration.renames` plan is no longer the supported path for published datasets.

**Changing a field type:** not supported in place. Create a replacement field (e.g. `amount_text`), register it with `createFieldTransition`, publish the additive change, backfill with `batchUpdateRecords`, then `prepareFieldTransitionFinish` + `publish`. See [guides/schema.md](./schema.md) §"Changing fields on datasets that already have data".

**Splitting one Pattern-1 dataset into a Pattern-2 pair:** there is no SDK helper for this — write a one-off script:

1. Create the new `*-bodies` dataset + schema
2. Iterate `listRecords` on the original, for each: `createRecord` on bodies, `patchRecord` on the original to set `bodyRecordId` and clear the heavy json field
3. Once verified, run a schema migration on the original to drop the heavy field

Schedule the migration during low traffic; the keepdx has no read-your-writes guarantee while a publish migration batch is in flight (see [guides/schema.md](./schema.md) §"Track migration progress").

---

## Dataset indexes

Query indexes (`kind: "query"`) are partial expression indexes scoped to one dataset (`WHERE "datasetId" = ... AND "deletedAt" IS NULL`):

```ts
const queued = await keepdx.datasets.createDatasetIndex(datasetId, { fieldCode: "status" });
// queued.status === "pending" — the worker builds it with CREATE INDEX CONCURRENTLY

const indexes = await keepdx.datasets.listDatasetIndexes(datasetId);
// [{ indexName, fieldCode, kind, status, sizeBytes, indexScans, isValid, ... }]

await keepdx.datasets.dropDatasetIndex(datasetId, indexes[0].indexName);
```

- Creation and deletion are **async**: `status` goes `pending → creating → ready`
  (or `failed` with `error`), and `dropping` while the worker removes the index.
  Poll `listDatasetIndexes` until `ready`/absent; writes are never blocked by the DDL.
- Max **6 query indexes per dataset**; the limit returns 422 `INDEX_LIMIT_EXCEEDED`.
- Only fields in the **current published schema** can be indexed.
- Set `meta: { indexed: true }` on a field (or tick **Create query index** in the console) and the
  next publish registers the index automatically. Overflow beyond the 6-index quota is
  returned as `warnings` from `publish()` and never fails the publish. `source` is
  `"publish"` for auto-created indexes and `"manual"` for explicit creates; turning
  `indexed` off only reclaims `publish` indexes.
- `kind: "unique"` indexes are managed by the field `constraints.unique` and are built
  (CONCURRENTLY) during publish, which fails if the index cannot become valid.
  They appear in the list but cannot be dropped through the index API. Removing `unique`
  from the field (and publishing) drops it automatically.
- Index status/`isValid` comes from the registry + `pg_index`; failed creation is recorded as
  `status: "failed"` with `error`.
- Indexes that physically exist but are not in the registry (created by the old endpoint or
  manually) are returned with `legacy: true` and `source: "legacy"`. Non-unique legacy indexes
  can be dropped through the same `dropDatasetIndex` call; unique ones must go through the
  field constraint.

---

## Field type quick reference

Supported `dataType` values (from `@keepdx/db/field-ui-types`):

```
text · string · long_text          ← strings (long_text uses textarea by default)
number · integer · int · float · decimal
boolean
date · datetime · time · date_range
json                                ← the escape hatch for any structured payload
url · email · phone · file · color
computed                            ← virtual numeric field, one of:
                                      · constraints.formula: arithmetic over this
                                        dataset's number/integer fields (operands may
                                        themselves be computed fields; acyclic, ≤5 deep)
                                      · constraints.aggregate: SUM/COUNT/AVG/MIN/MAX
                                        over another dataset's records that reference
                                        this record (master–detail rollups, optional
                                        pre-aggregation filter conditions; expr may use
                                        lookup paths refField.targetField through the
                                        child's own dataset_ref fields, or the child's
                                        own computed formula fields, e.g. sum(total_price))
                                      Evaluated at read time, sortable/filterable,
                                      never written by clients
```

Each `dataType` has compatible `uiType` values; pass a mismatched pair and the server returns 422 `field_ui_type_datatype_mismatch`. If unsure, omit `uiType` — the server picks a sensible default.

Conventions worth following:

- **Display label** of an entity → `text` (avoid `long_text`; lists truncate anyway)
- **Free-form body** → `json` (typed in app code via `as MyType` cast on `record.data[field]`)
- **Sort key for lists** → `datetime`, always ISO 8601 strings
- **Soft state** (archive, hidden, draft) → `boolean`, default `false`

---

## TL;DR

- Start with Pattern 1. It covers > 80% of use cases including AI chat.
- Reach for Pattern 2 only when list payloads visibly bloat.
- Pattern 3 is for genuinely append-only workloads.
- Pattern 4 is for ≥ MB-scale or binary content.
- **Never** model "one record per nested item" unless those items need their own server-side search/sort — otherwise a `json` array on the parent is cheaper.

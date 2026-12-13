# Records: create, read, patch, delete, filter, aggregate, import

All custom fields live in a JSONB `data` object. Record responses contain:

- `data` — raw, writable field values
- `enriched` — computed values, lookup labels, file URLs (read-only)
- `revision` — the optimistic-concurrency token used by patch / delete
- `discardedFields` — keys that were not in the current published schema

JSON output (the default) keeps both objects; `--table` merges `enriched` into the row
(human terminal only — agents must never pass it).

## Create and verify

```bash
keepdx datasets records create <dataset-id> --data '{"title":"Hello","qty":3}'
keepdx datasets records list <dataset-id>
keepdx datasets records get <dataset-id> <record-id>
```

New records are pinned to the dataset's current published schema version.

For retry-safe creation, pass an idempotency key. Repeating the same key returns the same
record; keys expire after 24 hours:

```bash
keepdx datasets records create <dataset-id> --data '{"title":"Hello"}' --idempotency-key order-42
```

## Patch and delete

Writes use the record revision. `records get` shows `revision`; `--if-match` is **required**
for patch and delete and prevents overwriting a newer version:

```bash
keepdx datasets records get <dataset-id> <record-id>
keepdx datasets records patch <dataset-id> <record-id> --data '{"title":"Updated"}' --if-match 3
keepdx datasets records delete <dataset-id> <record-id> --if-match 3
```

A stale `--if-match` fails instead of silently overwriting. Confirm deletes with the user.

## Search and sort

`records list` supports server-side filter, sort, and pagination. Repeat `--filter` / `--sort`
for multiple entries: filters are AND-combined, sorts are multi-level.

```bash
# field:op:value — ops: like/ilike, eq, gt/gte/lt/lte, in
keepdx datasets records list <dataset-id> --filter 'code:like:121' --filter 'goods_type:eq:tile'

# OR group: entries match ANY, then AND with --filter
# e.g. goods_type=tile AND (code OR color_code OR batch OR brand name contains the keyword)
keepdx datasets records list <dataset-id> \
  --filter 'goods_type:eq:tile' \
  --or-filter 'code:ilike:12' --or-filter 'color_code:ilike:12' \
  --or-filter 'batch:ilike:12' --or-filter 'brand_id.name:ilike:12'

# in takes multiple values separated by | (comma is NOT a separator)
keepdx datasets records list <dataset-id> --filter 'code:in:12|12105'

# Sort: field:direction (asc/desc, default desc); system columns allowed
keepdx datasets records list <dataset-id> --sort 'code:asc' --sort 'updatedAt:desc'

# Lookup fields: a dataset_ref can reach into the referenced dataset
keepdx datasets records list <dataset-id> --filter 'brand_id.name:like:RJ' --sort 'brand_id.name:asc'

# Computed fields are evaluated server-side
keepdx datasets records list <dataset-id> --sort 'total_price:desc' --filter 'total_price:gte:1000'
```

Notes:

- `--filter` entries are AND-combined. `--or-filter` entries form one OR group, which is
  then AND-ed with `--filter` — the typical "one search box across multiple fields" shape.
  Max 8 conditions per OR group; `pagination.total` counts the OR union correctly.
- Lookup paths (`refField.targetField`) support single-value `dataset_ref` fields only, max 4
  per request. The target field must exist in the target's published schema.
- Computed fields accept numeric ops only (`eq/gt/gte/lt/lte`); `like/ilike/in` are rejected.
- With any filter/sort, `pagination.total` is `COUNT(*) WHERE <filters>`. Without them it
  reads the maintained `dataset.recordCount` column.

## Aggregate records

`records aggregate` computes dataset-level aggregates with no parent record — dashboards,
global totals, grouped stats. Same visibility as `records list`; the same filter syntax.

```bash
# Global totals (one row)
keepdx datasets records aggregate <dataset-id> --select sum:total_price --select count

# count with an alias: count:<alias>
keepdx datasets records aggregate <dataset-id> --select count:n --select sum:amount:total

# With a filter
keepdx datasets records aggregate <dataset-id> --select sum:total_price --filter 'goods_type:eq:tile'

# Grouped totals (max 1000 groups by default)
keepdx datasets records aggregate <dataset-id> --select sum:amount:total --select count --group-by status --limit 100

# Computed fields work as select fields
keepdx datasets records aggregate <dataset-id> --select sum:total_price:global_value
```

`--select` format is `fn[:field[:alias]]`, where fn = sum/count/avg/min/max. `count` takes no
field — write `count:<alias>` (or `count::<alias>`). Writing `count:<x>` where you meant a
field is a common trap; the error says the field is unknown. Empty result sets return numeric
`null` for sum/avg/min/max (count returns 0). The response includes `executionMs`.

Aggregating an aggregate computed field is optimized with a pre-grouped join. If an aggregate
is still slow, prefer aggregating stored fields and deriving the rest client-side.

## Batch import

Use for bulk sync. Workflow notifications are skipped to avoid log storms. Supports a JSON
array or NDJSON, auto-split into 500-record batches per request.

```bash
keepdx datasets records import <dataset-id> --file records.json
keepdx datasets records import <dataset-id> --file records.ndjson
cat data.json | keepdx datasets records import <dataset-id> --file @-
```

JSON array:

```json
[{ "data": { "title": "Hello", "qty": 3 } }, { "data": { "title": "World", "qty": 5 } }]
```

NDJSON:

```
{"data": {"title": "Hello", "qty": 3}}
{"data": {"title": "World", "qty": 5}}
```

Sample output:

```
[1/2000] 500/500 inserted (0 errors)
[2/2000] 998/1000 inserted (2 errors)
  error at index 3: field "title" value already exists
Done: 998000 inserted, 2000 errors, 1000000 total
```

Field validation matches per-record creation (required, type, uniqueness). Uniqueness
conflicts are detected both within and across batches.

## Data input forms

`--data` and `--constraints` accept:

- inline JSON: `--data '{"key":"value"}'`
- a file: `--data @./payload.json`
- stdin: `--data @-`

Unknown `data` keys (not in the current published schema) are discarded before writing. The
response includes `discardedFields`, so typos are visible instead of silently persisted.

## Storage model

Datasets are backed by PostgreSQL. Record values live in a single JSONB `data` object, not in
individual columns:

- Field types are application-level constraints, not SQL column types.
- Filters and queries operate on JSONB.
- Adding or removing fields needs no DDL; schema evolution is handled by schema versions.

## Counting records

`dataset.recordCount` is maintained by triggers and read in milliseconds. Preferred ways:

- `keepdx datasets records list <dataset-id>` -> `pagination.total`
- SDK `keepdx.datasets.countRecords(datasetId)`
- SDK `keepdx.datasets.listRecords(datasetId)` -> `pagination.total`

With filters, `total` is the matched count (`COUNT(*) WHERE ...`), not the full dataset.
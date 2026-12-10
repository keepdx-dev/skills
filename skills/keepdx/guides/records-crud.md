# Records CRUD

`keepdx.datasets.*` exposes all record operations. A dataset is identified by **UUID**
(`datasetId`), not by `code` — resolve it once via `keepdx.orgs.listApps(orgId)` →
`keepdx.apps.listDatasets(appId)` and cache it.

## Field value validation

Writes validate each field by `dataType`; the same validator is used for field `defaultValue`
and migration `plan.defaults`.

| Type | Accepted value |
| --- | --- |
| `date` | `YYYY-MM-DD` |
| `datetime` | RFC3339 with timezone; **stored normalized to UTC** (`2026-12-03T10:00:00+08:00` → `2026-12-03T02:00:00Z`) |
| `time` | `HH:MM` or `HH:MM:SS` |
| `date_range` | `{"start":"YYYY-MM-DD","end":"YYYY-MM-DD"}`, `start <= end`; a two-item array is normalized to the object |
| `email` | single address, no display name |
| `url` | absolute `http` / `https` URL |
| `phone` | E.164, e.g. `+8613800138000` |
| `integer` | integral JSON number (no `1.5`) |
| `multiselect` | array of non-empty strings (static option values checked when configured) |

Strings still honor `minLength` / `maxLength` / `pattern` / `enum`; numbers honor
`minimum` / `maximum`. `computed` fields are read-only and cannot be written.

## Read vs write shape

Record responses have three layers:

```ts
{
  data: { status: "open", amount: 100 },          // raw writable values; POST/PATCH accept only this
  enriched: {                                     // read-only display values; never send back
    status: { value: "open", label: "In progress" },
    total_with_tax: 110,
    contract: "https://...",                      // presigned file URL
  },
}
```

- `data` contains only raw writable values; `date` / `datetime` still follow the rules above.
- `enriched` holds computed values, option labels, `dataset_ref` labels, and file URLs.
  Field permissions (`none` / `masked`) also apply here.
- Initialize edit forms from `data`; render tables with `enriched[code] ?? data[code]`.
- Sending `enriched` or computed fields in POST/PATCH fails or is ignored — do not round-trip
  the whole response.

## Concurrent writes

Every record has `revision` (starts at 1, increments on every update/delete).

```ts
const rec = await keepdx.datasets.getRecord(datasetId, recordId);

await keepdx.datasets.patchRecord(datasetId, recordId, { data: { status: "paid" } }, rec.revision);
await keepdx.datasets.deleteRecord(datasetId, recordId, rec.revision);
```

- PATCH/DELETE send `If-Match: <revision>`; the SDK requires the `revision` argument.
- Missing revision → 428 `PRECONDITION_REQUIRED`; stale revision → 409 `record_conflict`.
  Re-fetch and retry with the new revision.
- Batch update items accept `expectedRevision` (optional; when set, stale rows fail individually).

Create retries can use an idempotency key:

```ts
await keepdx.datasets.createRecord(datasetId, { schemaVersionId, data }, "order-123");
```

The same `(datasetId, user, key)` returns the same record instead of creating a duplicate.
Keys are remembered for 24 hours; after that the key can create a new record.

## List

```ts
const { items } = await keepdx.datasets.listRecords(datasetId);
// items: KeepDXRecord[]
```

### Typed data with generics

When the application knows its field shape, generics give `data` full type inference:

```ts
interface OrderData {
  title: string;
  qty: number;
  status: "pending" | "done";
}

const { items } = await keepdx.datasets.listRecords<OrderData>(datasetId);
items[0].data.title; // string
items[0].data.qty; // number
```

Without a generic, `data` is `Record<string, unknown>`.

`KeepDXRecord` shape:

```ts
type KeepDXRecord<T = Record<string, unknown>> = {
  id: string;
  datasetId?: string;
  schemaVersionId?: string;
  revision: number; // optimistic-concurrency token
  data: T; // defaults to Record<string, unknown>
  discardedFields?: string[]; // write responses only: unknown keys that were dropped
  createdBy?: string | null;
  createdAt?: string;
  updatedBy?: string | null;
  updatedAt?: string;
};
```

`listRecords` is paginated: pass `{ page, pageSize }` and receive `{ items, pagination }`.
It also accepts `filter`, `orFilter`, and `sort` arrays with the same syntax as the CLI:

```ts
const { items, pagination } = await keepdx.datasets.listRecords<OrderData>(datasetId, {
  page: 1,
  pageSize: 50,
  filter: ["status:eq:paid", "amount:gte:100"],
  orFilter: ["title:ilike:order", "code:ilike:order"],
  sort: ["createdAt:desc"],
});
```

### Counting records

`listRecords().pagination.total` and `countRecords()` read the trigger-maintained
`dataset.recordCount` column directly — millisecond reads, no full-table `COUNT(*)`:

```ts
// Via listRecords
const { pagination } = await keepdx.datasets.listRecords(datasetId);
console.log(pagination.total); // 568733

// Direct
const { count } = await keepdx.datasets.countRecords(datasetId);
```

With filters, `pagination.total` is the matched count (`COUNT(*) WHERE ...`).

## Get one

```ts
const record = await keepdx.datasets.getRecord(datasetId, recordId);
// getRecord<OrderData>(datasetId, recordId) -> record.data is OrderData
```

404 means not found **or** not visible under RLS (the SDK does not distinguish).

## Create

```ts
const record = await keepdx.datasets.createRecord(datasetId, {
  schemaVersionId: svId,
  data: {
    title: "First record",
    qty: 3,
    tags: ["alpha", "beta"],
  },
});
```

The generic form constrains the payload:
`createRecord<OrderData>(datasetId, { schemaVersionId, data })`.

`schemaVersionId` must match the dataset's **current published version**. If a newer version
was published after you read it, the call fails with `422 SCHEMA_VERSION_STALE` — refresh the
dataset / schema version and retry.

**Unknown keys are discarded, not rejected.** Keys that are not in the current schema are
removed before writing and returned in `discardedFields`:

```ts
const record = await keepdx.datasets.createRecord(datasetId, {
  schemaVersionId: svId,
  data: { title: "ok", typo_field: "x" },
});
// record.discardedFields => ["typo_field"]
```

## Update (patch)

```ts
const rec = await keepdx.datasets.getRecord(datasetId, recordId);
await keepdx.datasets.patchRecord(datasetId, recordId, {
  data: { qty: 4 }, // partial: shallow-merged into existing data
}, rec.revision);
```

Patch is a **shallow merge**. Clear a field by sending `null` (subject to `isRequired`).
Unknown keys are also discarded and returned in `discardedFields`; a patch containing only
unknown keys writes nothing and returns the current record.

Generic form: `patchRecord<OrderData>(datasetId, recordId, { data: { qty: 4 } }, revision)`.

## Delete

```ts
const rec = await keepdx.datasets.getRecord(datasetId, recordId);
const { ok, id } = await keepdx.datasets.deleteRecord(datasetId, recordId, rec.revision);
```

The server soft-deletes (history retained). Re-creating the same logical entity is allowed;
IDs differ.

## Batch import

Large imports skip workflow notifications to avoid log storms. Max 500 records per call:

```ts
const { inserted, errors, warnings, total } = await keepdx.datasets.batchImportRecords(datasetId, {
  records: [{ data: { title: "Item 1", qty: 10 } }, { data: { title: "Item 2", qty: 20 } }],
});
// inserted: number of rows written
// errors: { index, error }[]
// warnings: { index, discardedFields }[]
// total: rows submitted
```

For more than 500 records, split client-side and loop. Workflow webhooks and push
notifications are not sent during import.

## Batch update (backfill)

Shallow-merge `data` by record id for field-evolution backfills (max 500 per call). Also
skips workflow notifications:

```ts
const { updated, errors, warnings, total } = await keepdx.datasets.batchUpdateRecords(datasetId, {
  updates: [
    { id: recordId1, data: { amount_text: "12.50" } },
    { id: recordId2, data: { amount_text: "99.00" } },
  ],
});
```

Each row is validated independently (required / type / constraints / references / uniqueness).
Partial success is allowed; failures are returned in `errors` with their `index`.

## Record history (migration snapshots)

When a record's schema version is migrated, the prior shape is snapshotted:

```ts
const snapshots = await keepdx.datasets.listRecordHistory(datasetId, recordId);
// RecordSnapshotRow[] — newest first; contains data + schemaVersionId + migrationBatchId
```

## Form field options (dropdowns / refs)

Option fields (single/multi select, dataset refs) need their option list resolved. The server
returns the right shape per field type:

```ts
const opts = await keepdx.datasets.getFieldFormOptions(datasetId, schemaVersionId, fieldCode);
// opts.sourceKind: "static" | "dataset_ref"
// opts.options: { value: string; label: string; disabled?: boolean }[]
```

## Common 4xx pitfalls

| Status | Likely cause                                                             | Fix                                                                       |
| ------ | ------------------------------------------------------------------------ | ------------------------------------------------------------------------- |
| 400    | bad UUID format or malformed JSON                                        | check payload shape                                                       |
| 401    | no session cookie and no `x-api-key`                                     | see `auth.md`                                                             |
| 403    | RLS rejection (not a member, or write policy violated)                   | confirm `app.recordWritePolicy` + dataset RLS                             |
| 404    | wrong `datasetId` OR record not visible under RLS                        | resolve the dataset via `apps.listDatasets` first                         |
| 409    | stale `revision`                                                         | re-fetch and retry with the new revision                                  |
| 422    | type mismatch, constraint violation, or missing required field           | diff against the schema with `listFields(datasetId, schemaVersionId)`     |

See `errors.md` for the catch pattern.
# Datasets, schema versions, fields

A dataset has many schema versions. At most one is `published` (the current one); the others
are `draft` or `pending_publish`. Fields belong to a specific schema version.

```
draft ──submit──> pending_publish ──publish──> published
  ↑                    │                          │
  └────withdraw────────┘                          └── superseded by the next publish
```

- A dataset has at most **one draft** at a time.
- Fields can only be added, updated, or deleted on a **draft**.
- Publishing makes the draft the current schema; records are migrated in batches.

## Create a dataset

```bash
keepdx datasets list
keepdx datasets create --code orders
keepdx datasets get <dataset-id>
```

Options: `--public-read`, `--write-policy creator_own|members_all`, `--meta '{}'`.

## Add a field (full workflow)

```bash
# 1. Find the dataset
keepdx datasets list

# 2. Find or create a draft schema version
keepdx datasets schema-versions list <dataset-id>
keepdx datasets schema-versions create <dataset-id>

# 3. Add the field to the draft
keepdx datasets fields add <schema-version-id> --code title --type string --label "Title" --required

# 4. Verify
keepdx datasets fields list <dataset-id> --schema-version-id <schema-version-id>

# 5. Submit (draft -> pending_publish)
keepdx datasets schema-versions submit <dataset-id> <schema-version-id>

# 6. Publish (pending_publish -> published)
keepdx datasets publish <dataset-id> --schema-version-id <schema-version-id>
```

To keep editing a submitted version, move it back to draft:

```bash
keepdx datasets schema-versions withdraw <dataset-id> <schema-version-id>
```

To clone the current published version into a new draft (the usual "edit the schema" path):

```bash
keepdx datasets schema-versions create <dataset-id> --clone-from <published-svId>
```

Only `draft` / `pending_publish` versions can be deleted:

```bash
keepdx datasets schema-versions delete <dataset-id> <schema-version-id>
```

## Verify a field exists

```bash
# Published version (default)
keepdx datasets fields list <dataset-id>

# A specific draft
keepdx datasets fields list <dataset-id> --schema-version-id <svId>

# JSON output for scripting
keepdx datasets fields list <dataset-id> --json | jq '.[] | select(.fieldCode == "title")'
```

## Field code naming

`fieldCode` must match `^[a-z][a-z0-9_]{0,62}$` (lowercase letter first; only lowercase
letters, digits, underscores; max 63 chars). The server lowercases it on write, so
`--code orderId` stores `orderid`.

Use **snake_case** (`order_id`, `created_at`). Field codes are used directly in SQL, so
lowercase underscore style matches PostgreSQL conventions and avoids case confusion.

## Field data types

`--type` accepts:

`string`, `number`, `integer`, `boolean`, `date`, `datetime`, `time`, `date_range`, `json`,
`url`, `email`, `phone`, `file`, `computed`.

Value validation (same for writes, `defaultValue`, and migration `defaults`):

- `date` = `YYYY-MM-DD`; `datetime` = RFC3339 with timezone (stored as UTC);
  `time` = `HH:MM` / `HH:MM:SS`
- `date_range` = `{"start":"YYYY-MM-DD","end":"YYYY-MM-DD"}` with `start <= end`
- `email` = a single address without a display name; `url` = absolute http/https;
  `phone` = E.164 (`+8613800138000`)
- `integer` rejects decimals; `multiselect` requires an array of non-empty strings

`computed` is a virtual numeric field defined by an arithmetic formula over number/integer
fields of the same dataset. It is evaluated at read time, never stored, and cannot be
written by clients. It requires `--constraints '{"formula": "<expr>"}'` and must not be
`--required` or carry a `--default`.

```bash
keepdx datasets fields add <schema-version-id> --code total_price --type computed \
  --constraints '{"formula": "qty * price_cents / 100"}'
```

Formula grammar: number/integer field references (including other computed fields), numeric
literals, `+ - * /`, parentheses. Division by zero yields `null`. Computed fields can be used
in `records list --filter` (numeric ops only) and `--sort`. Computed-over-computed
dependencies must be acyclic and at most 5 levels deep.

## Cross-dataset aggregation (master–detail rollups)

A computed field can also aggregate records of **another** dataset that reference the
current record — order total = sum of its line items, customer lifetime spend, and so on.
Use `constraints.aggregate` instead of `formula` (exactly one of the two).

```bash
keepdx datasets fields add <orders-schema-version-id> --code order_amount --type computed \
  --constraints '{"aggregate":{"fn":"sum","datasetId":"<order-items-dataset-uuid>","refField":"order_id","expr":"price_cents * qty"}}'

# With optional filters on the child records
keepdx datasets fields add <orders-schema-version-id> --code paid_amount --type computed \
  --constraints '{"aggregate":{"fn":"sum","datasetId":"<order-items-dataset-uuid>","refField":"order_id","expr":"price_cents * qty","filter":[{"field":"status","op":"eq","value":"paid"}]}}'
```

`aggregate` keys:

- `fn`: `sum` / `count` / `avg` / `min` / `max` (`count` takes no `expr`)
- `datasetId`: the child dataset's **UUID** (not code); same app, published version required
- `refField`: field of the child dataset that stores the parent record id. If it is a
  `dataset_ref`, it must point back at the parent dataset
- `expr`: arithmetic over the child's number/integer fields (same grammar as `formula`).
  Operands may also be lookup paths `refField.targetField` (max 4) or the child's own
  computed `formula` fields. Nested aggregate fields are rejected
- `filter`: optional, max 8 conditions, validated against the child schema

Parents with no matching children evaluate to `0`. Aggregates respect RLS. They work in
`records list --filter` / `--sort` and inside OR groups. For large child datasets, create an
expression index on the reference field:
`keepdx datasets index create <child-dataset-id> --field <refField>`.

## Reference fields (dataset_ref)

A reference field stores the UUID of a record in another dataset. It is not a separate
data type: it is a `string` field whose `constraints.optionsSource` declares the target.
That is what enables lookup filter/sort (`brand_id.name:like:...`) and the `{value, label}`
expansion in responses.

```bash
keepdx datasets fields add <schema-version-id> --code brand_id \
  --type string --ui-type select \
  --constraints '{"optionsSource":{"kind":"dataset_ref","targetDatasetId":"<target-dataset-uuid>","valueFrom":"record_id","labelFrom":{"fieldCode":"name"}}}'
```

Rules enforced at save time (422 on violation):

- `targetDatasetId` is a **dataset UUID, not a code**, and the target must be in the same app.
- The target dataset must already have a published schema version.
- `labelFrom.fieldCode` must exist in the target's effective schema.
- `valueFrom` must be `"record_id"`.
- The multi-value variant uses `--ui-type multiselect`; lookup filter/sort does not support
  multi-value references yet.

By default a reference expands to `{value, label}` in record responses. To gain lookup
semantics **without** changing the response shape, add `"expandLabels": false`; responses
keep the raw UUID string while `refField.targetField` filter/sort still works.

End-to-end example:

```bash
# 1. Target dataset with a display field, published
keepdx datasets create --code brand
keepdx datasets schema-versions create <brand-dataset-id>            # -> <brand-sv-id>
keepdx datasets fields add <brand-sv-id> --code name --type string --label "Name"
keepdx datasets publish <brand-dataset-id> --schema-version-id <brand-sv-id>

# 2. Reference field on the source dataset (draft -> publish)
keepdx datasets schema-versions create <goods-dataset-id>            # -> <goods-sv-id>
keepdx datasets fields add <goods-sv-id> --code brand_id --type string --ui-type select \
  --constraints '{"optionsSource":{"kind":"dataset_ref","targetDatasetId":"<brand-dataset-id>","valueFrom":"record_id","labelFrom":{"fieldCode":"name"}}}'
keepdx datasets publish <goods-dataset-id> --schema-version-id <goods-sv-id>

# 3. Lookup filter/sort now works on the published schema
keepdx datasets records list <goods-dataset-id> --filter 'brand_id.name:like:RJ' --sort 'brand_id.name:asc'
```

Notes:

- Lookup resolution always uses the **published** schema; a field added on a draft has no
  effect until publish.
- Records referencing a target record are validated at write time (the target must exist
  and be visible).
- A reference field tolerates dangling legacy values at read time: the join misses, sorts
  put them last, and filters do not match.

## Field constraints

`--constraints` accepts only these keys (unknown keys are rejected with 422
`field_constraints_unknown_key`):

| Key | Meaning |
| --- | --- |
| `unique` | exact-value uniqueness enforced on record writes |
| `enum` | value must be one of the listed values |
| `minLength` / `maxLength` | length bounds (text: Unicode code points; json: serialized length) |
| `minimum` / `maximum` | numeric bounds |
| `pattern` | regex the value must match |
| `optionsSource` | static options or a `dataset_ref` reference |
| `formula` | computed-field expression (with `--type computed`) |
| `aggregate` | cross-dataset aggregation for computed fields |

`--label` sets the display name (stored in `meta.fieldLabel`). It works on create and update.

## Schema evolution (datasets with data)

`fieldCode` and `dataType` are storage semantics. After a dataset is published they are
immutable:

- `fields update <fieldId> --type <new>` -> 422 `field_data_type_immutable`
- `fields update <fieldId> --code <new>` -> 422 `field_code_immutable`
- Delete a published field and re-add the same code with a different type ->
  422 `field_data_type_reuse_forbidden`

To change a type, use field evolution (console or SDK; the CLI has no dedicated command yet):

1. Add a replacement field to the draft with a type suffix, e.g. `amount_text`.
2. Register `POST /datasets/{id}/field-transitions` with
   `{ schemaVersionId, fromFieldCode, toFieldCode }`.
3. Publish the additive change; the old field stays.
4. Backfill with `PATCH /datasets/{id}/records/batch` (SDK `batchUpdateRecords`).
5. `POST /datasets/{id}/field-transitions/{transitionId}/finish`, then publish.

Other changes:

- A constraints-only change (for example adding `optionsSource` to an existing `string`
  field) needs no record migration; stored values are kept and are not re-validated.
- `uiType`, display name, and order remain editable.
- Reference validity is enforced at record write time, not at publish.

See `records-crud.md` and `schema.md` for the SDK equivalents and migration details.
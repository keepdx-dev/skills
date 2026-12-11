# Schema versions, fields, publish, migrations

A dataset has many `schema_versions`. At most one is `published` (the "current"); others are `draft` or `pending_publish`. Fields live under a specific schema version.

## Lifecycle

```
draft ──submitSchemaVersion──> pending_publish ──publish──> published
  ↑                                  │                          │
  └────withdrawSchemaVersion─────────┘                          └── superseded by next publish
        (back to draft for more edits)                             (records auto-migrated via batch)
```

## List versions

```ts
const schemaVersions = await keepdx.datasets.listSchemaVersions(datasetId);
// SchemaVersionRow[] — sort/pick by status
const draft = schemaVersions.find((v) => v.status === "draft");
const published = schemaVersions.find((v) => v.status === "published");
```

## Create / clone a version

```ts
// Empty new draft (rare — usually clone the published one)
const schemaVersion = await keepdx.datasets.createSchemaVersion(datasetId, {
  meta: { note: "v2 cleanup" },
});

// Clone all fields from an existing version (typical for "edit current schema")
const v2 = await keepdx.datasets.createSchemaVersion(datasetId, {
  cloneFromVersionId: published.id,
  meta: { note: "v2 cleanup" },
});
```

## Delete a draft

Only `draft` / `pending_publish` versions can be deleted.

```ts
await keepdx.datasets.deleteSchemaVersion(datasetId, draftVersionId);
```

To move a `pending_publish` version back to `draft` for more edits (without deleting it):

```ts
await keepdx.datasets.withdrawSchemaVersion(datasetId, versionId);
```

## Fields

`fieldCode` must match `^[a-z][a-z0-9_]{0,62}$` (lowercase letter first; only lowercase letters, digits, underscores; max 63 chars). The server lowercases it on save, so prefer snake_case (`order_id`) — camelCase (`orderId`) would be stored as `orderid`.

```ts
// List
const fields = await keepdx.datasets.listFields(datasetId, schemaVersionId);
// schemaVersionId is optional — omit to get the published version's fields

// Create (against a specific schema version)
const field = await keepdx.datasets.createField(schemaVersionId, {
  fieldCode: "priority",
  dataType: "integer",
  uiType: "number_input",
  isRequired: false,
  defaultValue: 1,
  fieldOrder: 5,
  constraints: { minimum: 1, maximum: 5 },
  meta: { label: "Priority" },
});

// Update (by fieldId — fieldCode/dataType/uiType/constraints/etc are editable on draft versions)
await keepdx.datasets.updateField(field.id, { isRequired: true });
// e.g. turn an existing string field into a reference field (no data migration at publish):
await keepdx.datasets.updateField(brandIdField.id, {
  uiType: "select",
  constraints: {
    optionsSource: {
      kind: "dataset_ref",
      targetDatasetId: brandDatasetId,
      valueFrom: "record_id",
      labelFrom: { fieldCode: "name" },
    },
  },
});

// Delete
await keepdx.datasets.deleteField(field.id);
```

Field edits on a `published` version are rejected — clone to a draft first.

### Changing fields on datasets that already have data

`fieldCode` and `dataType` are **storage semantics**. After a dataset has been published they are immutable:

- `updateField(fieldId, { dataType: "..." })` → 422 `field_data_type_immutable`
- `updateField(fieldId, { fieldCode: "..." })` → 422 `field_code_immutable`
- Delete a published field and re-add the same `fieldCode` with a different type → 422 `field_data_type_reuse_forbidden`

To change a type, use **field evolution**:

1. Create a replacement field in a draft (usually with a type suffix, e.g. `amount_text`).
2. Register the transition: `createFieldTransition(datasetId, { schemaVersionId, fromFieldCode: "amount", toFieldCode: "amount_text" })`.
3. Publish the additive change (old field still present; safe fast-publish).
4. Backfill the new field. One-click copy from the old field (`backfillFieldTransition`) explicitly converts
   each value to the target type; unconvertible records are returned in `errors` and left untouched.
   `batchUpdateRecords` / CSV import / manual edits remain available for custom data.
   ```ts
   const r = await keepdx.datasets.backfillFieldTransition(datasetId, transition.id, { limit: 500 });
   // { updated, failed, remaining, errors: [{ recordId, message }] }
   ```
5. Call `prepareFieldTransitionFinish` (deletes the old field and submits a draft), then `publish`.
   It refuses with 409 `field_transition_backfill_incomplete` while `backfilledCount < requiredCount`.
   `requiredCount` counts records where the **old** field has a non-empty value; records with no old value
   are not required to be backfilled. `field-transitions[].requiredCount` / `backfilledCount` expose progress.

```ts
const replacement = await keepdx.datasets.createField(draftId, {
  fieldCode: "amount_text",
  dataType: "string",
  isRequired: false, // keep optional until backfill is done
});

const transition = await keepdx.datasets.createFieldTransition(datasetId, {
  schemaVersionId: draftId,
  fromFieldCode: "amount",
  toFieldCode: replacement.fieldCode,
});

// after backfill
const prepared = await keepdx.datasets.prepareFieldTransitionFinish(datasetId, transition.id);
await keepdx.datasets.publish(datasetId, prepared.schemaVersionId, {});
```

Other changes:

- **Constraints-only change** (e.g. adding `optionsSource` to an existing `string` field): no record migration; stored values are kept as-is and are NOT re-validated at publish.
- `uiType` can change within the same `dataType`; display name (`meta.fieldLabel`) and order are always editable.
- Reference (`dataset_ref`) fields tolerate dangling/legacy values at read time: lookup joins miss, filters don't match. Reference validity is enforced at record write time, not at publish.

### Field constraints

`constraints` accepts only these keys; unknown keys are rejected with 422 `field_constraints_unknown_key`:

| Key | Meaning |
| --- | --- |
| `unique` | exact-value uniqueness enforced on record writes |
| `enum` | value must be one of the listed values |
| `minLength` / `maxLength` | length bounds (text: Unicode code points; json: serialized length) |
| `minimum` / `maximum` | numeric bounds |
| `pattern` | regex the value must match |
| `optionsSource` | static options or a `dataset_ref` reference (below) |
| `formula` | arithmetic expression of a `computed` field; operands may be number/integer fields or other computed fields (acyclic, ≤5 deep). See [storage-patterns.md](./storage-patterns.md) §Field type quick reference |
| `aggregate` | cross-dataset aggregation of a `computed` field: `{ fn: "sum", datasetId: "<child-dataset-uuid>", refField: "order_id", expr: "price_cents * qty", filter: [{field, op, value}] }` — rolls up the child records that reference the current record (master–detail); `expr` may use lookup paths `refField.targetField` through the child's own dataset_ref fields; exactly one of `formula`/`aggregate`; parents without children evaluate to 0 |

Static options (rendered as a select):

```ts
await keepdx.datasets.createField(schemaVersionId, {
  fieldCode: "status",
  dataType: "string",
  uiType: "select",
  constraints: {
    optionsSource: {
      kind: "static",
      options: [
        { value: "open", label: "Open" },
        { value: "closed", label: "Closed" },
      ],
    },
  },
});
```

### Reference fields (dataset_ref)

A reference field stores the UUID of a record in another dataset. It is not a separate dataType — it is a `string` field whose `constraints.optionsSource` declares the target. This enables lookup filter/sort (`listRecords` with `brand_id.name:like:...` / `sort: ["brand_id.name:asc"]`, see [storage-patterns.md](./storage-patterns.md)) and the `{value, label}` expansion in record responses.

```ts
await keepdx.datasets.createField(schemaVersionId, {
  fieldCode: "brand_id",
  dataType: "string",
  uiType: "select", // multiselect for multi-value references (UUID arrays)
  constraints: {
    optionsSource: {
      kind: "dataset_ref",
      targetDatasetId: brandDatasetId, // dataset UUID, NOT the code; same app
      valueFrom: "record_id", // required literal
      labelFrom: { fieldCode: "name" }, // target field used as display label
    },
  },
});
```

Rules enforced at save time (422 on violation):

- `targetDatasetId` is a **dataset UUID, not a code**, and must belong to the same app.
- The target dataset must have a published schema version; references always use its current published version.
- `labelFrom.fieldCode` must exist in the target's current published schema.
- Lookup filter/sort supports single-value references only; multi-value (`multiselect`) references store UUID arrays and cannot be used in lookup paths yet.
- Lookup resolution uses the **published** schema — the reference field takes effect only after publish.

## Submit then publish

```ts
// 1. Lock the draft (no further field edits)
await keepdx.datasets.submitSchemaVersion(datasetId, draftVersionId);
// status: draft → pending_publish

// 2. Diff against current published — decide what migration plan you need
const diff = await keepdx.datasets.getSchemaDiff(datasetId, {
  from: publishedVersionId, // optional; defaults to current published
  to: draftVersionId,
});
// diff.requiredWithoutDefault lists fields that MUST have a default in the migration plan

// 2.5 Preflight: verify existing records against tightened constraints
const preflight = await keepdx.datasets.preflightSchemaVersion(datasetId, draftVersionId);
// preflight.ok === false => publish is blocked
// preflight.violations: [{ fieldCode, kind, count, samples }]

// 3. Publish (kicks off a background migration batch for all existing records)
const { dataset, migrationBatchId } = await keepdx.datasets.publish(datasetId, draftVersionId, {
  defaults: { priority: 1 }, // value for new required fields
});
```

If `migrationBatchId` is null, no existing records needed migration.

## Track migration progress

```ts
// All batches for a dataset
const batches = await keepdx.datasets.listMigrationBatches(datasetId);

// One batch
const batch = await keepdx.datasets.getMigrationBatch(datasetId, migrationBatchId);
// batch.status: "pending" | "running" | "completed" | "failed" | "cancelled"
// batch.processedCount / batch.totalCount / batch.errorSamples
```

For UI: poll `getMigrationBatch` until `status` is terminal (`completed` / `failed` / `cancelled`).

Batches are **persistent jobs** (the server resumes `pending`/`running` batches after a restart).
`running` can be cancelled cooperatively (the worker stops before the next page), and
`failed`/`cancelled` batches can be retried from their saved cursor:

```ts
await keepdx.datasets.cancelMigrationBatch(datasetId, migrationBatchId);
await keepdx.datasets.retryMigrationBatch(datasetId, migrationBatchId);
```

A retried batch keeps already-migrated records; only records still on the source version are processed.

## Patch dataset config

Not schema-related but lives on `datasets`:

```ts
await keepdx.datasets.patch(datasetId, {
  isPublicRead: true, // anonymous read access
  recordWritePolicy: "creator_own", // override app-level policy; null = inherit
  meta: { title: "Order data", description: "Master data referenced by the order dropdown" },
});
```

### Public read contract

`isPublicRead` is **read-only**; writes always require an authenticated user.

For anonymous requests:

- `GET /datasets/{id}` returns a public projection: `id`, `code`, and `meta.title` / `meta.note`
  only (no internal meta, write policy, or version pointer).
- `GET /datasets/{id}/schema-versions` returns only the `published` version.
- `GET /datasets/{id}/fields` always uses the current published version, even if a draft
  `schemaVersionId` is supplied. `password` fields are omitted; `computed` fields are included
  but their formula/aggregate definitions are stripped. Field `meta` is reduced to `fieldLabel`.
- `GET /datasets/{id}/records` / `GET .../records/{recordId}` project `data` onto the
  published public fields: removed/old fields, password values, `createdBy` and `updatedBy`
  are not returned. File fields are returned as presigned URLs.
- `computed` values are evaluated under the caller's RLS: cross-dataset aggregates only see
  records of datasets that are also publicly readable.
- `dataset_ref` values are expanded to `{ value, label }` when the referenced dataset is also
  public; otherwise the label falls back to the UUID.
- Public aggregate/query cannot group or filter on hidden fields (422).

The platform does **not** host a default public page. A public page is your own static site
(deployed as an app), calling these read-only APIs and optionally bound to the app's CNAME.

## Field-level permissions

Datasets can hide or mask individual fields per user/role/public. The SDK exposes the
capability summary and the admin API:

```ts
const caps = await keepdx.datasets.getDatasetCapabilities(datasetId);
// caps.canWrite / canManageAcl / readAllFields
// caps.fields.salary = { readMode: "masked", canWrite: false, maskType: "range" }

// Requires acl.manage (org owner/admin or app_admin)
await keepdx.datasets.putDatasetFieldPolicies(datasetId, {
  policies: [
    { fieldCode: "salary", subjectType: "role", subjectId: "app_viewer", readMode: "none" },
    { fieldCode: "salary", subjectType: "role", subjectId: "app_admin", readMode: "masked", maskType: "range", maskConfig: { step: 10000 } },
    { fieldCode: "phone", subjectType: "public", readMode: "masked", maskType: "phone" },
  ],
  deletes: [{ fieldCode: "salary", subjectType: "role", subjectId: "app_editor" }],
});
```

- Rules bind to `datasetId + fieldCode`, so new schema versions inherit them.
- Resolution: explicit user > role (highest readMode, `canWrite` OR) > public > default.
- `none` fields are absent from `data`; `masked` fields are masked server-side.
- Masked/hidden fields cannot be used in filter/sort/groupBy/aggregate, and raw SQL is
  blocked for actors with restricted fields unless they hold `dataset.field.read_all`.
- Writes to `canWrite=false` fields return 422 `field_not_writable`.
- `computed` fields cannot be more visible than their local formula dependencies.
- `dataset_ref` labels follow the target field's policy: hidden → UUID fallback, masked → masked label.
- Workflow/webhook payloads are rendered with the rule creator's field permissions.
- Admin role permissions: `keepdx.apps.listRoles(appIdOrCode)` / `putRole(appIdOrCode, roleCode, permissions)`.



## Workflow rules (notifications / webhooks)

A rule is either **record-triggered** (`evaluation: "event"`) or a **scheduled reminder**
(`evaluation: "time"`). It posts to one or more notification channels.

```ts
const rule = await keepdx.datasets.createWorkflowRule(datasetId, {
  name: "notify-on-new-order",
  evaluation: "event",
  trigger: "insert", // insert | update | both
  enabled: true,
  conditionJson: {
    all: [{ path: "status", op: "eq", value: "done" }],
  },
  aggregation: "none",
  templateBody: "New order: {{ data.title }}",
  templateContentType: "text/plain",
  channelIds: [channelId],
});

await keepdx.datasets.patchWorkflowRule(datasetId, rule.id, { enabled: false });
await keepdx.datasets.deleteWorkflowRule(datasetId, rule.id);
```

Field codes are snake_case (`amount_ml`, `fed_at`), matching `datasetSchemaField.fieldCode`.

### Event aggregation

`conditionJson` only sees the current record. For cross-record totals use `aggregation: "query"`.
Supported `aggregation` values:

| value | behavior |
| --- | --- |
| `none` | fire once per matching record change (default) |
| `window` | fire once per fixed window when `aggregationCount` matching events have arrived |
| `day` | fire once per local day when `aggregationCount` matching events have arrived |
| `query` | run an aggregate query over the dataset and fire once per bucket when the threshold is met |

```ts
// "Today's total milk intake reached 800ml"
await keepdx.datasets.createWorkflowRule(datasetId, {
  name: "day-milk-limit",
  evaluation: "event",
  trigger: "insert",
  aggregation: "query",
  aggregationTimezone: "Asia/Shanghai",
  queryJson: {
    metric: "sum", // count | sum | avg | min | max
    field: "amount_ml",
    op: "gte", // gt | gte | lt | lte | eq | ne
    value: 800,
    window: { kind: "day", field: "fed_at" }, // or { kind: "all" }
    filter: { all: [{ path: "kind", op: "ne", value: "water" }] },
  },
  templateBody:
    "Milk today: {{query.value}}ml ({{query.rows}} feeds), threshold {{query.threshold}}ml",
  channelIds: [channelId],
});
```

- `window.kind: "day"` uses the rule's `aggregationTimezone` (default `Asia/Shanghai`); `field` is `createdAt` or a `datetime`/`date` field code.
- `sum/avg/min/max` require a `number`/`integer` field.
- The rule creator must have full read access to every referenced field (masked fields are rejected with 422).
- A query rule fires at most once per bucket (day / `all`); the next day starts a new bucket.

### Scheduled reminder

`evaluation: "time"` fires when the newest matching record is older than `intervalSeconds`.
It is evaluated every minute by the single listener leader, so no record change is required.

```ts
await keepdx.datasets.createWorkflowRule(datasetId, {
  name: "time-to-feed",
  evaluation: "time",
  aggregation: "none",
  aggregationTimezone: "Asia/Shanghai",
  scheduleJson: {
    mode: "since_last",
    field: "fed_at", // createdAt or a datetime field code
    intervalSeconds: 4 * 3600,
    repeatSeconds: 0, // 0 = once per feed; >0 = repeat while overdue
    quietHours: { start: "23:00", end: "06:00" }, // optional
    filter: {},
  },
  templateBody:
    "Last feed {{schedule.lastAt}}, {{schedule.elapsed}} ago — time to feed.",
  channelIds: [channelId],
});
```

- No records → no reminder (avoids firing immediately after app creation).
- A new matching record resets the timer automatically.
- `intervalSeconds` must be >= 300; `repeatSeconds` is `0` or >= 1800.
- `quietHours` supports crossing midnight.

### Template placeholders

```text
{{event}} {{dataset.code}} {{dataset.name}} {{rule.name}} {{count}}
{{query.value}} {{query.threshold}} {{query.rows}}
{{window.start}} {{window.end}}
{{schedule.elapsed}} {{schedule.lastAt}}
{{record.id}} {{record.datasetId}} {{record.schemaVersionId}}
{{data}} {{data.<fieldCode>}}
```

The webhook body is always wrapped as a WeCom `msgtype: text` envelope; `templateBody` is
the `text.content` value. Do not put a full JSON envelope in `templateBody`.

Notification channels live under
`keepdx.apps.{listNotificationChannels, createNotificationChannel, patchNotificationChannel, deleteNotificationChannel}`.
Channels are app-scoped (`appId`), not per-user. Create/patch/delete requires app admin or
org owner/admin. Non-admin members receive `id/name/kind/enabled` plus a masked URL
(`headers` and the full URL are not returned). Webhook URLs must be `https` and cannot point
at private, loopback, link-local, or cloud-metadata addresses.

## Common mistakes

| Symptom                                              | Cause                                                                 | Fix                                                                                   |
| ---------------------------------------------------- | --------------------------------------------------------------------- | ------------------------------------------------------------------------------------- |
| 422 on `publish`                                     | required new fields lack a default in the migration plan              | use `getSchemaDiff` first, fill `defaults` for everything in `requiredWithoutDefault` |
| 409 on `submitSchemaVersion`                         | version is already `published` or `pending_publish`                   | clone a fresh draft                                                                   |
| Records visible to old schema but missing new fields | publish happened but the migration batch is still `pending`/`running` | poll `getMigrationBatch`                                                              |
| Need to change a field code/type                     | `fieldCode` / `dataType` are immutable after publish                  | create a replacement field and use `createFieldTransition` (see §"Changing fields…")    |

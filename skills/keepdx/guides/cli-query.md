# SQL queries

`keepdx datasets query` and `keepdx query` run read-only SQL against one or more datasets.
Use them for analytics that filters and aggregates cannot express (JOINs, CTEs, window
functions, `GROUP BY` expressions).

## Field access

Every custom field lives in the `data` JSONB column. Field codes are **not** standalone
columns:

```sql
-- WRONG
SELECT spu_code, amount FROM records

-- CORRECT
SELECT data->>'spu_code' AS spu_code, (data->>'amount')::numeric AS amount FROM records
```

The underlying CTE is `SELECT * FROM "record"`. The `record` table has only `data` plus
system columns. Field codes are never expanded.

Type casting:

| Field type | Access                           | Aggregation / comparison |
| ---------- | -------------------------------- | ------------------------ |
| string     | `data->>'field_code'`            | use directly             |
| number     | `(data->>'field_code')::numeric` | must cast                |
| boolean    | `(data->>'field_code')::boolean` | must cast                |

System columns (no JSONB access needed): `id`, `datasetId`, `schemaVersionId`, `data`,
`createdBy`, `createdAt`, `updatedAt`, `updatedBy`, `deletedAt`.

## Single dataset

```bash
# Discover columns and JSONB paths
keepdx datasets query <dataset-id> --describe --json

# Aggregate
keepdx datasets query <dataset-id> \
  --sql "
    SELECT data->>'spu_code' AS spu_code,
           SUM((data->>'amount')::numeric) AS total_qty,
           SUM((data->>'sum_deal_price')::numeric) AS total_revenue
    FROM records
    GROUP BY data->>'spu_code'
    ORDER BY total_qty DESC
    LIMIT 10" \
  --json

# Read SQL from a file
keepdx datasets query <dataset-id> --sql @analysis.sql

# Limits and timeout
keepdx datasets query <dataset-id> --sql "SELECT * FROM records" --limit 5000 --timeout 20

# Memory for large queries
keepdx datasets query <dataset-id> \
  --sql "SELECT data->>'spu_code', COUNT(*) FROM records GROUP BY data->>'spu_code'" \
  --work-mem 256MB
```

Restrictions:

- Only `SELECT` is allowed; writes (INSERT/UPDATE/DELETE/DROP) are rejected.
- Queries run under a read-only role; RLS is bypassed at the connection level and the
  dataset CTE enforces isolation.
- Default timeout 30s (max 60s). Default row limit 1000 (max 10000).
- Visibility matches `records list`: the `records` CTE contains every non-deleted record of
  the dataset, regardless of the schema version it is pinned to. `schemaVersionId` tells you
  which version a row uses.
- User-defined CTEs are supported. They are merged with the dataset CTEs.
- UUID columns serialize as standard strings, safe to feed into `field:in:` filters or JOINs.

## Cross-dataset query

```bash
# Describe multiple datasets first
keepdx query --datasets "order-items,spu" --describe

# Declare aliases with alias=code, then use them in SQL
keepdx query \
  --datasets "oi=order-items,s=spu" \
  --sql "
    SELECT s.data->>'title' AS title,
           SUM((oi.data->>'amount')::numeric) AS sales_qty,
           SUM((oi.data->>'sum_deal_price')::numeric) AS revenue
    FROM oi JOIN s ON oi.data->>'spu_code' = s.data->>'merchant_code'
    GROUP BY s.data->>'title'
    ORDER BY sales_qty DESC
    LIMIT 10" \
  --json

# Rows with no match
keepdx query \
  --datasets "oi=order-items,s=spu" \
  --sql "
    SELECT s.data->>'merchant_code' AS merchant_code,
           s.data->>'title' AS title
    FROM s LEFT JOIN oi ON oi.data->>'spu_code' = s.data->>'merchant_code'
    WHERE oi.data->>'spu_code' IS NULL" \
  --json
```

Notes:

- `--datasets "alias=code,alias=code"` declares datasets and SQL aliases.
- Up to 5 datasets per query, all in the same app (resolved via `--app`).
- Number fields in JOIN conditions and aggregations must be cast with `::numeric`.
- Same restrictions as single-dataset queries.

## Query optimization

For large datasets (100K+ records):

1. **Create partial expression indexes on JOIN / GROUP BY fields.** This is the single most
   impactful optimization; without indexes PostgreSQL may do full-table hash joins that
   spill to disk.

   ```bash
   keepdx datasets index create spu --field merchant_code
   keepdx datasets index create order-items --field spu_code
   keepdx datasets index create spu --field series
   ```

   Indexes are partial (`WHERE datasetId = '...'`), scoped to one dataset. For
   `number` / `integer` fields the index uses a safe numeric extraction expression, so
   numeric range filters and sorts can use it. Dirty (non-numeric) values are treated as
   NULL and skipped instead of failing the query.

2. **Tune `work_mem` per query** for large JOINs (>1M rows):

   ```bash
   keepdx query --datasets "oi=order-items,s=spu" --work-mem 256MB --sql "..."
   ```

   `work_mem` only helps if the planner chooses a Hash Join. With indexes it may prefer a
   Nested Loop, which does not use `work_mem`; both plans are valid.

3. **Always use LIMIT.** The default is 1000 rows. Large result sets waste bandwidth.

4. **Avoid unnecessary DISTINCT** on high-cardinality fields.

5. **Cast numeric fields once** instead of repeating casts in the same query.

When to create an index:

- fields used in JOIN conditions (both sides)
- fields used in WHERE equality filters
- fields used in GROUP BY

Skip fields used only in SUM/AVG/COUNT, ORDER BY on computed values, and numeric fields used
with range conditions.

Reference performance (3.66M records, 32GB RAM):

- no indexes, 128MB `work_mem`: disk full error
- with indexes, Nested Loop: 6–19s (typical)
- with indexes, forced Hash Join: 20–44s (slower, disk spill)

Index creation and removal are async and do not block writes:

```bash
keepdx datasets index list <dataset-id>
keepdx datasets index drop <dataset-id> <index-name>
```

Unique indexes are managed by a field's `constraints.unique` and cannot be dropped here.
In the console field editor, "create query index" sets `meta.indexed = true`; the next publish
registers it (max 6 query indexes per dataset; overflow produces a publish warning).
// Bun / Node — full CRUD round-trip with createKeepDXWithApiKey.
// Run: KEEPDX_API_KEY=... DATASET_ID=... bun examples/node-cli-crud.ts
// Expects a published schema with fields: title (string, required), qty (number).
import { createKeepDXWithApiKey, destroyDefaultClients, KeepDXApiError } from "@keepdx/sdk";

interface OrderData {
  title: string;
  qty: number;
}

async function resolveSvId(p: ReturnType<typeof createKeepDXWithApiKey>, datasetId: string) {
  const versions = await p.datasets.listSchemaVersions(datasetId);
  const pub = versions.find((sv) => sv.status === "published");
  if (!pub) throw new Error(`dataset ${datasetId} has no published schema version`);
  return pub.id;
}

async function main() {
  const keepdx = createKeepDXWithApiKey(process.env.KEEPDX_API_KEY!);
  const datasetId = process.env.DATASET_ID!;
  const svId = await resolveSvId(keepdx, datasetId);

  const created = await keepdx.datasets.createRecord<OrderData>(datasetId, {
    schemaVersionId: svId,
    data: { title: "hello", qty: 3 },
  });
  await keepdx.datasets.patchRecord<OrderData>(datasetId, created.id, { data: { qty: 4 } }, created.revision);
  const fresh = await keepdx.datasets.getRecord<OrderData>(datasetId, created.id);
  console.log("after patch qty =", fresh.data.qty); // 4
  const { items, pagination } = await keepdx.datasets.listRecords<OrderData>(datasetId);
  console.log(`listed ${items.length} / total ${pagination.total}`);
  await keepdx.datasets.deleteRecord(datasetId, created.id, fresh.revision);
}

main()
  .catch((e) => {
    if (e instanceof KeepDXApiError)
      console.error(`API ${e.status}: ${e.bodyText ?? ""} (${e.url})`);
    else console.error(e);
    process.exit(1);
  })
  .finally(() => destroyDefaultClients());

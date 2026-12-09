// Pattern 1: one record per conversation, messages in a `messages` json field.
// Schema: title(string,required) · messageCount(number) · lastActivityAt(datetime) · archived(boolean) · messages(json)
import { createKeepDXWithApiKey, destroyDefaultClients, KeepDXApiError } from "@keepdx/sdk";

interface Message {
  role: "user" | "assistant";
  content: string;
  at: string;
}
interface ConversationData {
  title: string;
  messageCount: number;
  lastActivityAt: string;
  archived: boolean;
  messages: Message[];
}

type P = ReturnType<typeof createKeepDXWithApiKey>;

async function resolveSvId(p: P, datasetId: string) {
  const versions = await p.datasets.listSchemaVersions(datasetId);
  const pub = versions.find((sv) => sv.status === "published");
  if (!pub) throw new Error(`dataset ${datasetId} has no published schema version`);
  return pub.id;
}
const now = () => new Date().toISOString();

async function createConversation(
  p: P,
  datasetId: string,
  svId: string,
  title: string,
  first: string,
) {
  const at = now();
  return p.datasets.createRecord<ConversationData>(datasetId, {
    schemaVersionId: svId,
    data: {
      title,
      messageCount: 1,
      lastActivityAt: at,
      archived: false,
      messages: [{ role: "user", content: first, at }],
    },
  });
}

// Pattern 1 append: read whole, push, rewrite the messages array via patch.
async function appendReply(p: P, datasetId: string, recordId: string, reply: string) {
  const convo = await p.datasets.getRecord<ConversationData>(datasetId, recordId);
  const at = now();
  const messages = [...convo.data.messages, { role: "assistant" as const, content: reply, at }];
  await p.datasets.patchRecord<ConversationData>(datasetId, recordId, {
    data: { messages, messageCount: messages.length, lastActivityAt: at },
  }, convo.revision);
}

async function listRecent(p: P, datasetId: string) {
  const { items } = await p.datasets.listRecords<ConversationData>(datasetId, {
    page: 1,
    pageSize: 20,
  });
  return items
    .filter((r) => !r.data.archived)
    .sort((a, b) => (a.data.lastActivityAt < b.data.lastActivityAt ? 1 : -1))
    .map((r) => ({
      id: r.id,
      title: r.data.title,
      messageCount: r.data.messageCount,
      lastActivityAt: r.data.lastActivityAt,
    }));
}

async function archive(p: P, datasetId: string, recordId: string) {
  const convo = await p.datasets.getRecord<ConversationData>(datasetId, recordId);
  await p.datasets.patchRecord<ConversationData>(datasetId, recordId, { data: { archived: true } }, convo.revision);
}

async function main() {
  const keepdx = createKeepDXWithApiKey(process.env.KEEPDX_API_KEY!);
  const datasetId = process.env.DATASET_ID!;
  const svId = await resolveSvId(keepdx, datasetId);
  const c = await createConversation(keepdx, datasetId, svId, "Order #42", "Where is my order?");
  await appendReply(keepdx, datasetId, c.id, "It ships tomorrow.");
  console.log(await listRecent(keepdx, datasetId));
  await archive(keepdx, datasetId, c.id);
}

main()
  .catch((e) => {
    if (e instanceof KeepDXApiError) console.error(`API ${e.status}: ${e.bodyText ?? ""}`);
    else console.error(e);
    process.exit(1);
  })
  .finally(() => destroyDefaultClients());

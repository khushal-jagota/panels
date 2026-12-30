type Conversation = Record<string, unknown>;
export type ExportChat = {
  title: string;
  date: string;
  row: Conversation;
  /** Null when the chat has no messages that can be read. */
  layout: "mapping" | "chat_messages" | null;
};

function conversations(json: string): ExportChat[] {
  const list: unknown = JSON.parse(json);
  if (!Array.isArray(list)) throw new Error("Choose a conversations.json file or the original ZIP.");
  return list.map((row: Conversation, index) => {
    const flat = Array.isArray(row?.chat_messages);
    const tree = !!row?.mapping && typeof row.mapping === "object" && !Array.isArray(row.mapping);
    const title = row?.title ?? row?.name;
    const time = flat ? Date.parse(String(row.created_at)) : Number(row?.create_time) * 1000;
    return {
      row,
      title: typeof title === "string" && title.trim() ? title : `Conversation ${index + 1}`,
      date: Number.isFinite(time) ? new Date(time).toLocaleDateString() : "",
      layout: flat ? "chat_messages" : tree ? "mapping" : null
    };
  });
}

export async function readChatExport(file: File): Promise<ExportChat[]> {
  if (!/\.zip$/i.test(file.name)) return conversations(await file.text());
  const { unzipSync, strFromU8 } = await import("fflate");
  const files = unzipSync(new Uint8Array(await file.arrayBuffer()), {
    filter: entry => /(^|\/)conversations(?:[-_]\d+)?\.json$/i.test(entry.name)
  });
  return Object.values(files).flatMap(bytes => conversations(strFromU8(bytes)));
}

const PART_CHATS = 20;
const PART_LETTERS = 4_000_000;

/** The first chat goes alone, so that a fault shows before the rest. */
export function* chatParts(rows: ExportChat[], indexes: number[]): Generator<number[]> {
  let part: number[] = [];
  let letters = 0;
  for (const [at, index] of indexes.entries()) {
    const size = JSON.stringify(rows[index].row).length;
    if (part.length && (at === 1 || part.length === PART_CHATS || letters + size > PART_LETTERS)) {
      yield part;
      part = [];
      letters = 0;
    }
    part.push(index);
    letters += size;
  }
  if (part.length) yield part;
}

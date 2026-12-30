type Conversation = Record<string, unknown>;
export type ExportChat = {
  title: string;
  date: string;
  row: Conversation;
  layout: "mapping" | "chat_messages";
};

function conversations(json: string): ExportChat[] {
  const list: unknown = JSON.parse(json);
  if (!Array.isArray(list)) throw new Error("Choose a conversations.json file or the original ZIP.");
  return list.map((row: Conversation, index) => {
    const flat = Array.isArray(row?.chat_messages);
    if (!flat && (!row?.mapping || typeof row.mapping !== "object"))
      throw new Error("Choose a supported conversation export.");
    const title = flat ? row.name : row.title;
    const time = flat ? Date.parse(String(row.created_at)) : Number(row.create_time) * 1000;
    return {
      row,
      title: typeof title === "string" && title.trim() ? title : `Conversation ${index + 1}`,
      date: Number.isFinite(time) ? new Date(time).toLocaleDateString() : "",
      layout: flat ? "chat_messages" : "mapping"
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

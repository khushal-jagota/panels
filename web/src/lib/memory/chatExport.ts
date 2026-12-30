type Conversation = Record<string, unknown>;
export type ExportChat = {
  title: string;
  date: string;
  row: Conversation;
  format: "chatgpt" | "claude-export";
};

function conversations(json: string): ExportChat[] {
  const list: unknown = JSON.parse(json);
  if (!Array.isArray(list)) throw new Error("Choose a conversations.json file or the original ZIP.");
  return list.map((row: Conversation, index) => {
    const claude = Array.isArray(row?.chat_messages);
    if (!claude && (!row?.mapping || typeof row.mapping !== "object"))
      throw new Error("This file is not a ChatGPT or Claude conversation export.");
    const title = claude ? row.name : row.title;
    const time = claude ? Date.parse(String(row.created_at)) : Number(row.create_time) * 1000;
    return {
      row,
      title: typeof title === "string" && title.trim() ? title : `Conversation ${index + 1}`,
      date: Number.isFinite(time) ? new Date(time).toLocaleDateString() : "",
      format: claude ? "claude-export" : "chatgpt"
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

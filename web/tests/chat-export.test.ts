import { expect, test } from "vitest";
import { chatParts, readChatExport } from "../src/lib/memory/chatExport";

// Risk: a large export goes in one request, a part loses a chat, or one bad row hides the others.
test("reads each chat of an export and sends all of them in small parts", async () => {
  const chats = Array.from({ length: 43 }, (_, i) => ({ title: `Chat ${i}`, create_time: 1_772_300_000, mapping: {} }));
  const list = [...chats, null, { title: "Broken" }, { title: "Long", mapping: { text: "x".repeat(4_000_000) } }];
  const rows = await readChatExport(new File([JSON.stringify(list)], "conversations.json"));
  expect(rows.filter(row => !row.layout).map(row => row.title)).toEqual(["Conversation 44", "Broken"]);
  const readable = rows.flatMap((row, i) => row.layout ? [i] : []);
  const parts = [...chatParts(rows, readable)];
  expect(parts.map(part => part.length)).toEqual([1, 20, 20, 2, 1]);
  expect(parts.flat()).toEqual(readable);
});

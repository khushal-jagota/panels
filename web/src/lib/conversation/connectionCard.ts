import { personal_reply } from "../../../../server/shared/message_replies";
import type { ConnectionCardRowBody } from "./view/contracts";
import type { CardAnswer } from "../connections/connect";

/** One line that says what a connection card asked and what came of it. */
export function connectionCardLine({ words }: ConnectionCardRowBody): string {
  return [words.title, words.settled ?? words.line].filter(Boolean).join(": ");
}

type Answer = { value: CardAnswer; label: string };
export function cardAnswers({ card }: ConnectionCardRowBody): Answer[] {
  if (personal_reply(card)) return [{ value: "once", label: "Send once" }, { value: "decline", label: "Cancel" }];
  const no: Answer = { value: "decline", label: "No" };
  if (card.type === "command") return [{ value: "allow_command", label: card.runs === "command" ? "Allow this command" : "Allow this script" }, no];
  if (card.type === "script") return [{ value: "once", label: "Allow this script" }, no];
  const once: Answer = { value: "once", label: "Allow once" };
  if (card.type !== "action" || card.tool === null) return [once, no];
  return [once, { value: "always", label: "Always allow" }, { value: "everything", label: `Always allow everything in ${card.service_name}` }, no];
}

/* The first part stays as it is: an emoji with the characters that belong to it, and line breaks. */
const HIDDEN = /(\p{Extended_Pictographic}[\uFE0F\u{1F3FB}-\u{1F3FF}]?\u200D?|\r\n|[\n\t])|[\p{C}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}]/gu;
/** A character that the screen does not show can make one address read as another, so its code stands there. */
export const visible = (text: string): string =>
  text.replace(HIDDEN, (found: string, keep?: string) => keep ?? `[U+${found.codePointAt(0)!.toString(16).toUpperCase().padStart(4, "0")}]`);

/** What a tool gets, as lines to read. */
export function requestLines(input: string): Array<{ name: string; value: string }> {
  let parsed: unknown;
  try { parsed = JSON.parse(input); } catch { parsed = null; }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return [{ name: "Request", value: visible(input) }];
  return Object.entries(parsed).map(([key, value]) => ({
    name: visible(key.replace(/([a-z0-9])([A-Z])/g, "$1 $2").replace(/[_-]+/g, " ").replace(/^./, first => first.toUpperCase())),
    value: visible(typeof value === "string" ? value : JSON.stringify(value, null, 2)),
  }));
}

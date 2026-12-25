import type { ConnectionCardRowBody } from "./view/contracts";
import type { CardAnswer } from "../connections/connect";

/** One line that says what a connection card asked and what came of it. */
export function connectionCardLine({ words }: ConnectionCardRowBody): string {
  return [words.title, words.settled ?? words.line].filter(Boolean).join(": ");
}

type Answer = { value: CardAnswer; label: string };
export function cardAnswers({ card }: ConnectionCardRowBody): Answer[] {
  const no: Answer = { value: "decline", label: "No" };
  if (card.type === "script") return [{ value: "once", label: "Allow this script" }, no];
  const once: Answer = { value: "once", label: "Allow once" };
  if (card.type !== "action" || card.tool === null) return [once, no];
  return [once, { value: "always", label: "Always allow" }, { value: "everything", label: `Always allow everything in ${card.service_name}` }, no];
}

/** What a tool gets, as lines to read. */
export function requestLines(input: string): Array<{ name: string; value: string }> {
  let parsed: unknown;
  try { parsed = JSON.parse(input); } catch { parsed = null; }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return [{ name: "Request", value: input }];
  return Object.entries(parsed).map(([key, value]) => ({
    name: key.replace(/([a-z0-9])([A-Z])/g, "$1 $2").replace(/[_-]+/g, " ").replace(/^./, first => first.toUpperCase()),
    value: typeof value === "string" ? value : JSON.stringify(value, null, 2),
  }));
}

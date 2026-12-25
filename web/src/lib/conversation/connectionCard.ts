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

/** What a tool gets, as lines to read. The first line names the thing, and the second says who gets it. */
export function requestLines(input: string): { label: string; preview: string | null; lines: Array<{ name: string; value: string }> } {
  let parsed: unknown;
  try { parsed = JSON.parse(input); } catch { parsed = null; }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return { label: "The request", preview: null, lines: [{ name: "Request", value: input }] };
  const lines = Object.entries(parsed).map(([key, value]) => ({
    key,
    name: key.replace(/([a-z0-9])([A-Z])/g, "$1 $2").replace(/[_-]+/g, " ").replace(/^./, first => first.toUpperCase()),
    value: typeof value === "string" ? value : JSON.stringify(value, null, 2),
  }));
  const named = (keys: RegExp) => lines.find(line => keys.test(line.key) && line.value.trim() !== "" && line.value.length < 200)?.value.replace(/\s+/g, " ") ?? null;
  const to = named(/^(to|recipient|recipients|channel|email|recipient_?email)$/i);
  return { label: named(/^(subject|title|summary|name)$/i) ?? "The request", preview: to && `To ${to}`, lines };
}

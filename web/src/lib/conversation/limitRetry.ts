import type { AccountCard } from "./accountCards";
import type { MessageDisplaySlot } from "../../components/conversation/viewport/threadController.svelte";
import { usageLimit } from "./transcript";

export const LIMIT_RETRY = Symbol("limit retry");
export const continuation = "Continue the turn that the usage limit interrupted.";

export type LimitRetry = {
  readonly latest: string | null;
  readonly accounts: AccountCard[];
  readonly accountId: string | null;
  model(id?: string): string | null;
  retry: (turn: string, accountId: string | null) => Promise<void>;
};

export const retryPrefix = "limit-retry-";

// A retry continues the saved session. Only a delivered continuation takes the place of
// the button. A refusal or uncertain send still needs its own recovery controls.
export function limitAttempts(slots: MessageDisplaySlot[]) {
  const hidden = new Set<string>();
  const repeated = new Set<number>();
  let priorKey = "", priorLimit = "";
  let retry = false;
  for (const { key, item, local } of slots) {
    if (local?.messageId.startsWith(retryPrefix) && !item &&
      (local.fate.kind === "sending" || local.fate.kind === "accepted" || local.fate.kind === "delivered" ||
        (local.fate.kind === "waiting" && !local.fate.paused))) hidden.add(key);
    if (item?.kind !== "row" || item.body.kind !== "inline") continue;
    const body = item.body.value;
    if (body.kind === "prompt") {
      retry = !!item.sender_message_id?.startsWith(retryPrefix) && body.content.length === 1 &&
        body.content[0]?.piece === "text" && body.content[0].text === continuation;
      if (retry) hidden.add(key);
    }
    if (body.kind !== "turn_ended") continue;
    const limit = body.ending === "failed" && usageLimit(body.error_summary);
    if (limit) {
      const identity = JSON.stringify([limit.tool, limit.account, limit.thisModelOnly, body.limited_model]);
      if (retry && priorLimit === identity) {
        hidden.add(priorKey);
        repeated.add(item.source_sequence);
      }
      priorKey = key;
      priorLimit = identity;
    } else priorLimit = "";
    retry = false;
  }
  return { slots: hidden.size ? slots.filter(slot => !hidden.has(slot.key)) : slots, repeated };
}

// The shared iPhone sentence omits the year. Its reset was in the future at the time of failure.
export function resetTime(sentence: string, createdAt: number): number | null {
  const match = /It resets on (\d+ [A-Za-z]+) at (\d\d:\d\d) UTC\./.exec(sentence);
  if (!match) return null;
  const failed = new Date(createdAt * 1000);
  const at = (year: number) => Date.parse(`${match[1]} ${year} ${match[2]} UTC`);
  const reset = at(failed.getUTCFullYear());
  return reset + 60000 <= failed.getTime() ? at(failed.getUTCFullYear() + 1) : reset;
}

export function resetWords(time: number, now: number) {
  const date = new Date(time);
  const day = date.toDateString() === new Date(now).toDateString() ? "today" :
    "on " + date.toLocaleDateString("en-GB", { day: "numeric", month: "long" });
  return `It resets ${day} at ${date.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" })}.`;
}

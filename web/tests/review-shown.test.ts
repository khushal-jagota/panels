import { expect, it } from "vitest";
import { finishRun, runShown, withNews, type PagePart, type ReviewPage } from "../src/lib/review/arrivals";
import type { WebReviewCard } from "../src/lib/review/queue";
import { shownAsk } from "../src/lib/review/asks";
import { chooseShown, reconcileShown, type ReviewShown } from "../src/lib/review/shown";

type Card = { id: string };
const queue = (ids: string[], lastWindow = true) => ({ waiting: ids.map(id => ({ id })), keyOf: (card: Card) => card.id, lastWindow });
const holds = (ids: string[]) => (key: string) => ids.includes(key);

it("keeps the card on screen and its parts in place when the queue changes, and chooses again only when it is gone", () => {
  let shown: ReviewShown = { kind: "choosing" };
  shown = reconcileShown(shown, queue(["A", "B", "C"]), holds(["A", "B", "C"]));
  expect(shown).toEqual({ kind: "card", key: "A" });

  shown = chooseShown(queue(["B", "C"]), "A");
  expect(shown).toEqual({ kind: "card", key: "B" });
  shown = reconcileShown(shown, queue(["M", "N", "B", "C"]), holds(["M", "N", "B", "C"]));
  expect(shown).toEqual({ kind: "card", key: "B" });

  shown = reconcileShown(shown, queue(["M", "N", "C"]), holds(["M", "N", "C"]));
  expect(shown).toEqual({ kind: "card", key: "M" });
  shown = reconcileShown(shown, queue(["P", "M", "N", "C"]), holds(["P", "M", "N", "C"]));
  expect(shown).toEqual({ kind: "card", key: "M" });

});

const conversation = (id: string) => ({ conversation_id: id, address_id: "t", owner_kind: "ticket" as const, owner_id: "t", title: "T", waiting_since: 1, recap: "" });
/** A card with the given question, version of the proposal, and newest message by conversation. */
function card(parts: { ask?: string; version?: number; messages?: Record<string, number>; read?: number }): WebReviewCard {
  return { key: "ticket:t", manager_id: null, skipped: false, skipTarget: { kind: "ticket", id: "t", marks: { proposal: null, messages: {}, asks: {} } }, item: {
    review_item_type: "ticket", ticket_id: "t", title: "T", waiting_since: 1,
    ask: parts.ask ? { review_item_type: "ask", ...conversation("a"), pending_ask: null, request_identity: parts.ask } : null,
    proposal: parts.version ? { review_item_type: "proposal", ticket_id: "t", field: "f", title: "T", waiting_since: parts.version, proposal_field: "f", proposal_id: parts.version } : null,
    messages: Object.entries(parts.messages ?? {}).map(([id, latest_sequence]) => ({ review_item_type: "message", ...conversation(id), latest_sequence, owner_read_through_sequence: parts.read ?? 0 })),
  } };
}
const name = ({ ask, proposal, message, ended }: PagePart) =>
  (ask ? `ask ${ask.request_identity}` : proposal ? `v${proposal.proposal_id}` : `${message!.item.conversation_id}>${message!.after}`) + (ended ? " ended" : "");

// Risk: the page that the owner reads moves or goes, because something changed in the background.
it("lets the queue only add parts or mark them as ended, and the owner take them away one by one", () => {
  const acted = new Set<string>();
  let page: ReviewPage | null = null;
  const news = (next: Parameters<typeof card>[0] | null | undefined) => {
    page = withNews(page, next ? card(next) : next, (part) => acted.has(name({ ...part, ended: false })), () => true);
    return page?.groups.map((group) => group.map(name)) ?? null;
  };
  // The queue names a question first, then the proposal, then the messages.
  expect(news({ version: 1, messages: { b: 1 } })).toEqual([["v1", "b>0"]]);
  expect(news({ ask: "1", version: 1, messages: { c: 1, b: 1 } })).toEqual([["v1", "b>0"], ["ask 1", "c>0"]]);
  const reread: ReviewPage = page!;
  expect(withNews(reread, reread.card, () => false, () => true), "the same news changes nothing").toBe(reread);
  // Filed again, read elsewhere, and answered elsewhere.
  expect(news({ ask: "2", version: 2, messages: { c: 1 } })).toEqual([["v1 ended", "b>0 ended"], ["ask 1 ended", "c>0"], ["ask 2", "v2"]]);
  // A queue that cannot say changes nothing, and a card that left the queue keeps all that it showed.
  expect(news(undefined)).toEqual([["v1 ended", "b>0 ended"], ["ask 1 ended", "c>0"], ["ask 2", "v2"]]);
  expect(news(null)!.flat()).toEqual(["v1 ended", "b>0 ended", "ask 1 ended", "c>0 ended", "ask 2 ended", "v2 ended"]);
  // A Reviewer who gives it back.
  expect(news({ version: 2 })!.flat()).toContain("v2");
  acted.add("v1");
  expect(news({ version: 2 })![0], "the owner leaves the old version").toEqual(["b>0 ended"]);
  // The owner's own decision is the last act that the card waits for.
  acted.add("v2");
  expect(news(null)).toBeNull();
  expect(news(null)).toBeNull();

  page = null;
  news({ version: 3, ask: "3" });
  acted.add("v3");
  expect(news({ version: 3, ask: "3" })!.flat(), "the queue still holds the decided part").toEqual(["ask 3", "v3"]);
  expect(news({ ask: "3" })).toEqual([["ask 3"]]);

  // The server keeps one read mark for each conversation. Mark read on the new message must not
  // clear the older question above it.
  page = null;
  const latest = (sequence: number, read = 0) => (page = withNews(page, card({ messages: { a: sequence }, read }), () => false, () => true))?.groups.flat().map(name);
  const seen = (after: number, through: number) => { page = runShown(page!, "a", after, through, through); };
  const finish = (after: number) => {
    const done = finishRun(page!, "a", after);
    page = done.page;
    return done.readThrough;
  };
  latest(5);
  // The first read already holds a message that came in before it.
  latest(6);
  seen(0, 6);
  expect(latest(6)).toEqual(["a>0"]);
  latest(8);
  seen(6, 8);
  // This one came in while the read was on its way.
  expect(latest(9)).toEqual(["a>0", "a>6", "a>8"]);
  seen(8, 9);
  expect(page!.runs.a!.map(({ late }) => late)).toEqual([false, true, true]);

  expect(finish(6)).toBeNull();
  expect(latest(9)).toEqual(["a>0", "a>8"]);
  expect(finish(0)).toBe(8);
  // Read on another device, the message stays, and does not hold back the mark of a newer one.
  expect(latest(12, 9)).toEqual(["a>8 ended", "a>9"]);
  seen(9, 12);
  expect(finish(9)).toBe(12);
  expect(latest(12, 9), "nothing waits after the owner's act").toBeUndefined();
});

// Risk: a proposal that ended before its text loaded has nothing to show and no button, so the card never goes.
it("takes away a proposal that ended before its text loaded, and nothing else", () => {
  const loaded = new Set<string>();
  const news = (before: ReviewPage | null, next: Parameters<typeof card>[0] | null) =>
    withNews(before, next && card(next), () => false, ({ proposal }) => !proposal || loaded.has(`v${proposal.proposal_id}`));
  const names = (page: ReviewPage | null) => page?.groups.flat().map(name) ?? null;

  const alone = news(null, { version: 1 });
  expect(names(alone), "it still waits, so it can still load").toEqual(["v1"]);
  expect(news(alone, null)).toBeNull();
  expect(names(news(alone, { version: 2 }))).toEqual(["v2"]);
  // The message beside it can hold a reply, so it stays with its own button.
  expect(names(news(news(null, { version: 1, messages: { a: 1 } }), null))).toEqual(["a>0 ended"]);
  loaded.add("v1");
  expect(names(news(alone, null)), "what the owner can read stays").toEqual(["v1 ended"]);
});

it("never leaves the end screen for a queue change, and walks to a later window without it or the card just finished", () => {
  const end = chooseShown(queue([]), "A");
  expect(end).toEqual({ kind: "end" });
  expect(reconcileShown(end, queue(["N", "A"]), holds(["N", "A"]))).toEqual({ kind: "end" });

  expect(chooseShown(queue([], false))).toEqual({ kind: "choosing", leaving: null });
  expect(reconcileShown({ kind: "choosing" }, queue(["Z"], true), holds(["Z"]))).toEqual({ kind: "card", key: "Z" });

  let shown = chooseShown(queue(["M"], false), "M");
  expect(shown).toEqual({ kind: "choosing", leaving: "M" });
  shown = reconcileShown(shown, queue(["M"], false), holds(["M"]));
  expect(shown).toEqual({ kind: "choosing", leaving: "M" });
  shown = reconcileShown(shown, queue(["Z"], true), holds(["Z"]));
  expect(shown).toEqual({ kind: "card", key: "Z" });
});

// Distinct risk: a conversation can wait on a permission and a question at once. The card drew the
// permission although the queue, its count and its skip named the newer question.
it("draws the ask that the queue names, and the other one when that ask is gone", () => {
  const permission = { ask_id: "p", title: "Run?", detail: null, options: [] };
  const question = { request_id: "q", questions: [] };
  const both = { pending_permission_ask: permission, pending_user_input: question };
  const named = (pending_ask: Parameters<typeof shownAsk>[0]["pending_ask"]) => ({ pending_ask });
  const newerQuestion = named({ kind: "user_input", ...question });
  expect(shownAsk(newerQuestion, both)).toEqual({ permission: null, userInput: question });
  expect(shownAsk(named({ kind: "permission", ...permission }), both)).toEqual({ permission, userInput: null });
  expect(shownAsk(newerQuestion, { ...both, pending_user_input: null })).toEqual({ permission, userInput: null });
});

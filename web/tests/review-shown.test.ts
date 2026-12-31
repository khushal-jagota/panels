import { expect, it } from "vitest";
import { noteServerTime } from "../src/lib/serverClock";
import { cardsOnPage, finishParts, messagesOf, readsThrough, withNews, withPositions, type PagePart, type ReviewPage } from "../src/lib/review/arrivals";
import type { ReviewPart } from "../src/lib/navigation/contracts";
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

const owner = { owner_kind: "ticket" as const, owner_id: "t" };
/** "v2" is version 2 of the proposal, "?3" is question 3, and "b4" is message 4 of conversation b. */
function part(name: string): ReviewPart {
  const kind = name[0]!, number = Number(name.slice(1));
  const each = { id: name, title: "T", waiting_since: number };
  if (kind === "v") return { review_item_type: "proposal", ...each, ticket_id: "t", field: "f", proposal_field: "f", proposal_id: number };
  if (kind === "?") return { review_item_type: "ask", ...each, ...owner, conversation_id: "a", ask_kind: "user_input", request_id: name, pending_ask: null, also_waiting: [] };
  return { review_item_type: "message", ...each, ...owner, conversation_id: kind, sequence: number, latest_sequence: number };
}
/** The page of one person with these parts, in the order of the queue. */
function card(parts: string[], sentAt: Record<string, number> = {}): WebReviewCard {
  return { key: "ticket:t", manager_id: null, skipped: false, skippedParts: new Set(), skipTarget: { kind: "ticket", id: "t", marks: {} }, item: {
    review_item_type: "page", ...owner, conversation_id: null, title: "T", waiting_since: 1, recap: "", parts: parts.map(id => ({ ...part(id), sent_at_ms: sentAt[id] })),
  } };
}
const name = ({ id, ended }: PagePart) => id + (ended ? " ended" : "");

// Risk: the page that the owner reads moves or goes, because something changed in the background.
it("lets the queue only add parts or mark them as ended, and the owner take them away one by one", () => {
  const acted = new Set<string>();
  let page: ReviewPage | null = null;
  const news = (next: string[] | null | undefined, openedAt = page?.visibleSince ?? 0, readStartedAt?: number, sentAt?: Record<string, number>) => {
    page = withNews(page, next ? card(next, sentAt) : next, ({ id }) => acted.has(id), () => true, openedAt, readStartedAt);
    return page?.groups.map((group) => group.map(name)) ?? null;
  };
  // What came in later stands below, also when the queue names it first.
  expect(news(["v1", "b1"])).toEqual([["v1", "b1"]]);
  page = withPositions(page!, { b: 1 });
  expect(news(["?1", "v1", "c1", "b1"])).toEqual([["v1", "b1"], ["?1", "c1"]]);
  expect(page!.groups.flat().map(({ late }) => late)).toEqual([false, false, true, true]);
  const reread: ReviewPage = page!;
  expect(withNews(reread, reread.card, () => false, () => true, 0), "the same news changes nothing").toBe(reread);
  // Filed again, read elsewhere, and answered elsewhere. A second question does not hide behind the first.
  expect(news(["v2", "c1", "?2", "?3"])).toEqual([["v1 ended", "b1 ended"], ["?1 ended", "c1"], ["v2", "?2", "?3"]]);
  // A queue that cannot say changes nothing, and a card that left the queue keeps all that it showed.
  expect(news(undefined)).toEqual([["v1 ended", "b1 ended"], ["?1 ended", "c1"], ["v2", "?2", "?3"]]);
  expect(news(null)!.flat()).toEqual(["v1 ended", "b1 ended", "?1 ended", "c1 ended", "v2 ended", "?2 ended", "?3 ended"]);
  // A Reviewer who gives it back.
  expect(news(["v2"])!.flat()).toContain("v2");
  acted.add("v1");
  expect(news(["v2"])![0], "the owner leaves the old version").toEqual(["b1 ended"]);
  // The owner's own decision is the last act that the card waits for.
  acted.add("v2");
  expect(news(null)).toBeNull();
  expect(news(null)).toBeNull();

  page = null;
  news(["v3", "?3"]);
  acted.add("v3");
  expect(news(["?3", "v3"])!.flat(), "the queue still holds the decided part").toEqual(["v3", "?3"]);
  expect(news(["?3"])).toEqual([["?3"]]);

  // A proposal that ended before its text loaded has nothing to read and no button, so it goes by itself.
  const loaded = new Set<string>();
  const unread = (before: ReviewPage | null, next: string[] | null) =>
    withNews(before, next && card(next), () => false, ({ id, proposal }) => !proposal || loaded.has(id), 0);
  const names = (at: ReviewPage | null) => at?.groups.flat().map(name) ?? null;
  const alone = unread(null, ["v1"]);
  expect(names(alone), "it still waits, so it can still load").toEqual(["v1"]);
  expect(unread(alone, null)).toBeNull();
  expect(names(unread(alone, ["v2"]))).toEqual(["v2"]);
  // The message beside it can hold a reply, so it stays with its own button.
  expect(names(unread(unread(null, ["v1", "a1"]), null))).toEqual(["a1 ended"]);
  loaded.add("v1");
  expect(names(unread(alone, null)), "what the owner can read stays").toEqual(["v1 ended"]);

  // Risk: the owner finishes a newer message first. The older one must still wait, and the newer
  // one must not come back from a queue that was read before the act.
  page = null;
  // The first read is still in flight at opening. The next one mixes an old message with a live one.
  news(["a5"], 7000);
  page = withPositions(page!, { a: 6, b: 7 });
  expect(news(["a5", "b7"], 7000, 6999)).toEqual([["a5", "b7"]]);
  // The HTTP header for 6.8 seconds reports 6. This must not make a6 look current.
  noteServerTime(6000, "header", 6800);
  const mixed = news(["a5", "b7", "a6", "a8"], 7000, 8100);
  noteServerTime(7000, "header", 7000);
  expect(mixed).toEqual([["a5", "b7", "a6"], ["a8"]]);
  page = finishParts(page!, ["b7"]);
  expect(news(["a5", "a6", "a8"])).toEqual([["a5", "a6"], ["a8"]]);
  // The one box finishes both of its messages. A reply to the newer box leaves the older ones.
  expect([[5, 6], [6], [8]].map((sequences) => readsThrough(page, "a", sequences))).toEqual([6, 0, 0]);
  page = finishParts(page!, ["a6"]);
  expect(news(["a5", "a6", "a8"])).toEqual([["a5"], ["a8"]]);
  // On return the live message joins the opening group, without reviving the finished reply.
  expect(news(["a5", "a6", "a8", "a9"], 10300)).toEqual([["a5", "a8", "a9"]]);
  expect(page!.groups.flat().some(part => part.late)).toBe(false);
  // The queue answers first. A late opening read must split the mixed batch without a false heading.
  news(["a5", "a8", "a9", "b10", "c10"], 10300, 10500, { b10: 10299, c10: 10301 });
  expect(page!.groups.flat().some(part => part.late)).toBe(false);
  page = withPositions(page!, { a: 9, b: 10 });
  const delayed = page.groups.map(group => group.map(name));
  expect(delayed).toEqual([["a5", "a8", "a9", "b10"], ["c10"]]);
  expect(page!.groups.flat().filter(part => part.late).map(name)).toEqual(["c10"]);
  // A later message in b has the same recorded time as the one that was waiting.
  news(["a5", "a8", "a9", "b10", "c10", "b11"], 10300, 10600, { b10: 10299, b11: 10299 });
  expect(page!.groups.flat().filter(part => part.late).map(name)).toEqual(["c10", "b11"]);
  page = finishParts(page!, ["a9", "b10", "c10", "b11"]);
  page = finishParts(page!, ["a5"]);
  expect(news(["a8"])).toEqual([["a8"]]);
  expect(readsThrough(page, "a", [8])).toBe(8);
  page = finishParts(page!, ["a8"]);
  expect(news(["a8"]), "nothing waits after the owner's act").toBeNull();
});

// Risk: each waiting message stands in a box of its own, as five boxes from one sender.
it("puts all waiting messages of a conversation in one box, and only a message that arrives in view in its own", () => {
  const boxes = (page: ReviewPage | null) => cardsOnPage(page).flat().map((box) => messagesOf(box).length ? messagesOf(box).map(({ id }) => id).join(" ") : box.id);
  const open = (names: string[], before: ReviewPage | null, since: number | null, busy?: (part: PagePart) => boolean) =>
    withNews(before, card(names), () => false, () => true, since, undefined, busy);
  let page = open(["a1", "a2", "v1", "a3", "?1", "a4", "a5"], null, 0);
  expect(boxes(page)).toEqual(["a1 a2 a3 a4 a5", "v1", "?1"]);

  page = withPositions(page!, { a: 5 });
  const all = ["a1", "a2", "v1", "a3", "?1", "a4", "a5", "a6"];
  page = open(all, page, 0);
  expect(boxes(page)).toEqual(["a1 a2 a3 a4 a5", "v1", "?1", "a6"]);
  expect(cardsOnPage(page).flat().map(({ late }) => late)).toEqual([false, false, false, true]);
  const [one, , , own] = cardsOnPage(page).flat();
  // The return joins them, from a hidden window and from any other place. A box that still sends or records waits.
  expect(boxes(open(all, page, 9))).toEqual(["a1 a2 a3 a4 a5 a6", "v1", "?1"]);
  expect(boxes(open(all, page, null))).toEqual(["a1 a2 a3 a4 a5 a6", "v1", "?1"]);
  expect(boxes(open(all, page, 9, ({ id }) => id === "a6"))).toEqual(["a1 a2 a3 a4 a5", "v1", "?1", "a6"]);
  // The one box keeps its element, and a message that joins from its own box alone gets a new one.
  expect(cardsOnPage(open(all, page, 9)).flat()[0]!.id).toBe(one!.id);
  const alone = finishParts(page!, ["a1", "a2", "a3", "a4", "a5"]);
  expect(cardsOnPage(open(all, alone, 9)).flat().map(({ id }) => id)).not.toContain(own!.id);
  // One message that ended elsewhere stays in the box, and the box still waits.
  const rest = cardsOnPage(open(["a1", "a3", "a4", "a5"], page, 0)).flat()[0]!;
  expect([rest.ended, rest.parts.filter(({ ended }) => ended).map(({ id }) => id)]).toEqual([false, ["a2"]]);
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

// Distinct risk: a conversation can wait on several questions at once. Each has its own card, and a
// card that drew another one would send the answer to the wrong question.
it("draws the question of its own card, and says when the agent no longer waits for it", () => {
  const permission = { kind: "permission" as const, ask_id: "p", title: "Run?", detail: null, options: [] };
  const question = { kind: "user_input" as const, request_id: "q", questions: [] };
  const view = { open_questions: [permission, question], is_running: true };
  const card = { ask_kind: "user_input" as const, request_id: "q", pending_ask: question };
  // The queue leaves out a question that is too large, and the conversation has it.
  expect(shownAsk({ ...card, pending_ask: null }, view)).toEqual({ permission: null, userInput: question, open: true });
  expect(shownAsk({ ask_kind: "permission", request_id: "p", pending_ask: null }, view)).toEqual({ permission, userInput: null, open: true });
  expect(shownAsk(card, null)).toEqual({ permission: null, userInput: question, open: false });
  expect(shownAsk(card, { ...view, open_questions: [permission] })).toEqual({ permission: null, userInput: question, open: false });
});

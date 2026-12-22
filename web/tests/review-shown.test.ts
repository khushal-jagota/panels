import { expect, it } from "vitest";
import { shownAsk } from "../src/lib/review/asks";
import { chooseShown, reconcileShown, type ReviewShown } from "../src/lib/review/shown";

type Card = { id: string };
const queue = (ids: string[], lastWindow = true) => ({ waiting: ids.map(id => ({ id })), keyOf: (card: Card) => card.id, lastWindow });
const holds = (ids: string[]) => (key: string) => ids.includes(key);

it("keeps the card on screen when the queue changes, and chooses again only when it is gone", () => {
  let shown: ReviewShown = { kind: "choosing" };
  shown = reconcileShown(shown, queue(["A", "B", "C"]), holds(["A", "B", "C"]));
  expect(shown).toEqual({ kind: "card", key: "A" });

  // Approving A chooses the next card. A refresh then inserts newer and older work: B stays.
  shown = chooseShown(queue(["B", "C"]), "A");
  expect(shown).toEqual({ kind: "card", key: "B" });
  shown = reconcileShown(shown, queue(["M", "N", "B", "C"]), holds(["M", "N", "B", "C"]));
  expect(shown).toEqual({ kind: "card", key: "B" });

  // B is decided on another device: the oldest card still waiting is chosen, and then kept.
  shown = reconcileShown(shown, queue(["M", "N", "C"]), holds(["M", "N", "C"]));
  expect(shown).toEqual({ kind: "card", key: "M" });
  shown = reconcileShown(shown, queue(["P", "M", "N", "C"]), holds(["P", "M", "N", "C"]));
  expect(shown).toEqual({ kind: "card", key: "M" });
});

it("never leaves the end screen for a queue change", () => {
  // The last card is skipped: nothing else waits in the last window.
  let shown = chooseShown(queue([]), "A");
  expect(shown).toEqual({ kind: "end" });
  // New work arrives, including a newer message on the card just answered. The end screen stays.
  shown = reconcileShown(shown, queue(["N", "A"]), holds(["N", "A"]));
  expect(shown).toEqual({ kind: "end" });
});

it("does not admit the end screen before the last window is read", () => {
  // Every card of the first window is hidden and more windows wait: Review is still choosing.
  expect(chooseShown(queue([], false))).toEqual({ kind: "choosing", leaving: null });
  expect(reconcileShown({ kind: "choosing" }, queue(["Z"], true), holds(["Z"]))).toEqual({ kind: "card", key: "Z" });
});

it("never chooses the card just finished again while it walks to a later window", () => {
  // M was answered, and a newer message in its conversation keeps it waiting. More windows follow.
  let shown = chooseShown(queue(["M"], false), "M");
  expect(shown).toEqual({ kind: "choosing", leaving: "M" });
  shown = reconcileShown(shown, queue(["M"], false), holds(["M"]));
  expect(shown).toEqual({ kind: "choosing", leaving: "M" });
  // The next window holds Z.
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

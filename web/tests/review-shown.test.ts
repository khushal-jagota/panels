import { expect, it } from "vitest";
import { withArrivals, type Arrivals } from "../src/lib/review/arrivals";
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

  let card: Arrivals | null = null;
  const parts = (...ids: string[]) => (card = withArrivals(card, "M", ids)).groups;
  // The queue names a question first, then the proposal, then the messages.
  expect(parts("proposal:1", "message:a")).toEqual([["proposal:1", "message:a"]]);
  expect(parts("ask:1", "proposal:1", "message:b", "message:a")).toEqual([["proposal:1", "message:a"], ["ask:1", "message:b"]]);
  expect(parts("ask:1", "proposal:2", "message:b", "message:a")).toEqual([["message:a"], ["ask:1", "message:b"], ["proposal:2"]]);
  expect(parts("ask:2", "proposal:2")).toEqual([["proposal:2"], ["ask:2"]]);
  expect(withArrivals(card, "N", ["ask:3", "proposal:3"]).groups).toEqual([["ask:3", "proposal:3"]]);
});

it("never leaves the end screen for a queue change", () => {
  let shown = chooseShown(queue([]), "A");
  expect(shown).toEqual({ kind: "end" });
  shown = reconcileShown(shown, queue(["N", "A"]), holds(["N", "A"]));
  expect(shown).toEqual({ kind: "end" });
});

it("walks to a later window without the end screen or the card just finished", () => {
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

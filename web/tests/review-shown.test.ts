import { expect, it } from "vitest";
import { finishRun, runShown, withArrivals, withLateMessages, type Arrivals, type MessageRuns } from "../src/lib/review/arrivals";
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

  // Risk: the server keeps one read mark for each conversation. Mark read on the new message would
  // also clear the older question above it.
  let open: MessageRuns | null = null;
  const latest = (latest_sequence: number, conversation_id = "a") => (open = withLateMessages(open, "M", [{ conversation_id, latest_sequence }]));
  const seen = () => open!.runs.a!.map(({ after, late, finished }) => [after, late, finished]);
  const finish = (after: number) => {
    const done = finishRun(open!, "a", after);
    open = done.runs;
    return done.readThrough;
  };
  latest(5);
  // The first read already holds a message that came in before it.
  expect(latest(6)).toBe(open);
  open = runShown(open!, "a", 0, 6, 5);
  expect(latest(6)).toBe(open);
  expect(seen()).toEqual([[0, false, false]]);
  latest(8);
  open = runShown(open!, "a", 6, 8, 8);
  latest(9);
  open = runShown(open!, "a", 8, 9, 9);
  expect(seen()).toEqual([[0, false, false], [6, true, false], [8, true, false]]);

  expect(finish(6)).toBeNull();
  expect(finish(0)).toBe(8);
  expect(finish(8)).toBe(9);
  // All read, the queue drops the conversation. A later message still gets a run of its own.
  withLateMessages(open, "M", []);
  latest(12);
  expect(seen().at(-1)).toEqual([9, true, false]);

  // Read on another device, an open run goes away with its messages.
  open = withLateMessages(open, "M", []);
  expect(open.runs).toEqual({});
  expect(withLateMessages(open, "N", [{ conversation_id: "a", latest_sequence: 12 }]).runs.a).toEqual([
    { after: 0, through: null, first: null, late: false, finished: false },
  ]);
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

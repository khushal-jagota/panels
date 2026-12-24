import { expect, it } from "vitest";
import { withArrivals, type Arrivals } from "../src/lib/review/arrivals";

it("puts each part that arrives below the parts of the open Review card", () => {
  let card: Arrivals | null = null;
  const show = (...parts: string[]) => (card = withArrivals(card, "t1", parts)).groups;

  // The queue names a question first, then the proposal, then the messages.
  expect(show("proposal:1", "message:a")).toEqual([["proposal:1", "message:a"]]);
  expect(show("ask:1", "proposal:1", "message:b", "message:a")).toEqual([["proposal:1", "message:a"], ["ask:1", "message:b"]]);
  expect(show("ask:1", "proposal:2", "message:b", "message:a")).toEqual([["message:a"], ["ask:1", "message:b"], ["proposal:2"]]);
  expect(show("ask:2", "proposal:2")).toEqual([["proposal:2"], ["ask:2"]]);

  expect(withArrivals(card, "t2", ["ask:3", "proposal:3"]).groups).toEqual([["ask:3", "proposal:3"]]);
});

import { expect, it } from "vitest";
import { squarePortrait } from "../src/lib/review/finalSquare";
import { reviewPlaceFacts } from "../src/lib/review/pass";
import type { NavigationReviewItem } from "../src/lib/types";

const mastheads = new Map([["t1", { manager: "Atlas Harbour" }]]);
const page = (owner_kind: "ticket" | "manager" | "chief", owner_id: string, title: string): NavigationReviewItem =>
  ({ review_item_type: "page", owner_kind, owner_id, title, conversation_id: null, waiting_since: 1, recap: "", parts: [] });
const ticketCard = page("ticket", "t1", "Survey the pier");

it("identifies each Review card owner and shows only active Managers or the Chief on the final page", () => {
  expect(reviewPlaceFacts(ticketCard, mastheads)).toEqual(["Atlas Harbour"]);
  expect(reviewPlaceFacts(page("manager", "m1", "Atlas Harbour"), mastheads)).toEqual(["Atlas Harbour"]);
  expect(reviewPlaceFacts(page("chief", "chief", "Chief of Staff"), mastheads)).toEqual(["Chief of Staff"]);
  expect(reviewPlaceFacts(ticketCard, undefined)).toEqual(["Review"]);
  expect(reviewPlaceFacts(null, mastheads)).toEqual(["Review"]);

  const avatar = { character: "wizard", eyes: "round" } as const;
  const chief = { avatar, avatar_default: avatar, colour: "colour-steel", colour_default: "colour-steel" } as const;
  const managers = (["ghost", "racer", "diver"] as const).map((character) => ({
    ...chief, id: character, settled: character === "ghost", black_and_white: character === "diver", avatar: { ...avatar, character },
  }));
  expect([0, 0.49, 0.5, 0.99].map(draw => squarePortrait({ chief, managers }, draw)).map(look => [look.avatar.character, look.black_and_white]))
    .toEqual([["racer", false], ["racer", false], ["diver", true], ["diver", true]]);
  expect(squarePortrait({ chief, managers: [managers[0]] }, 0.5)).toEqual(chief);
});

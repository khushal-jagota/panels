import { describe, expect, it } from "vitest";
import { seamColourOf, setDraft, clearDraft } from "../src/lib/avatars/avatars.svelte";
import { reviewCardLanded, seamTarget } from "../src/lib/stage/seams";

describe("the seams of a Ticket or a Review card", () => {
  it("follow the assigned avatar through preview and cancellation, and wait for its read", () => {
    const avatar = { character: "wizard", eyes: "round" } as const;
    const base = { avatar, avatar_default: avatar, colour_default: "colour-1" } as const;
    const data = { managers: [{ ...base, id: "m", settled: true, black_and_white: false, colour: "colour-2" as const }], chief: { ...base, colour: "colour-9" as const } };
    const owner = { kind: "manager", id: "m" } as const;
    expect(seamColourOf("m", undefined)).toBeNull();
    setDraft(owner, { avatar, colour: "colour-6" });
    expect(seamColourOf("m", data)).toBe("colour-6");
    expect(seamColourOf(null, data)).toBe("colour-9");
    clearDraft(owner);
    expect(seamColourOf("m", data)).toBe("colour-2");
  });

  it("pulse only when a card lands after another card, in its colour", () => {
    const card = (key: string, colour: string | null = "colour-1") => ({ card: key, colour });
    expect(reviewCardLanded(card("ticket:t1"), card("message:c2", "colour-2"))).toBe("colour-2");
    expect(reviewCardLanded({ final: "quiet" }, card("ticket:t1"))).toBeNull();
    expect(reviewCardLanded(null, card("ticket:t1"))).toBeNull();
    expect(reviewCardLanded(card("ticket:t1"), { final: "new" })).toBeNull();
    expect(reviewCardLanded(card("ticket:t1"), card("ticket:t1"))).toBeNull();
    expect(reviewCardLanded(card("ticket:t1", null), card("ticket:t1"))).toBeNull();
    expect(reviewCardLanded(card("ticket:t1"), card("ticket:t2", null))).toBeNull();
  });
});

describe("the one colour the seams settle on", () => {
  // The final page's colour once had its own layer and timing, and jumped on arrival from another
  // page.
  it("is Review's view while there is one, else the place's", () => {
    expect(seamTarget("colour-3", null)).toEqual({ colour: "colour-3", step: "deep" });
    expect(seamTarget(null, null)).toEqual({ colour: null, step: "deep" });
    expect(seamTarget("colour-gold", { final: "quiet" })).toEqual({ colour: "colour-gold", step: "deep" });
    expect(seamTarget("colour-gold", { final: "new" })).toEqual({ colour: "colour-gold", step: "lit" });
    expect(seamTarget("colour-gold", { card: "ticket:t1", colour: "colour-4" })).toEqual({ colour: "colour-4", step: "deep" });
    expect(seamTarget("colour-gold", { card: "ticket:t1", colour: null })).toBeNull();
  });
});

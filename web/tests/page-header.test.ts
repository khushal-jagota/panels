import { render } from "svelte/server";
import { describe, expect, it } from "vitest";
import PageRecap from "../src/components/pageHeader/PageRecap.svelte";
import { RECAP_AWAIT_LIMIT_MS } from "../src/lib/pageHeader/config";

const body = (recap: string, requestedAt: number | null, updatedAt: number | null = null): string =>
  render(PageRecap, { props: { kind: "chief", id: "chief", recap, times: { requestedAt, updatedAt } } }).body;

describe("the recap under a page title", () => {
  it("says one is being written only for a recap that was asked for, and only for the wait", () => {
    const now = Math.floor(Date.now() / 1000);
    const awaited = body("", now);
    expect(awaited).toContain("Writing a new update");
    expect(awaited).not.toContain("Ask for an update");
    for (const unasked of [body("", null), body("", now - RECAP_AWAIT_LIMIT_MS / 1000 - 1)]) {
      expect(unasked).not.toContain("Writing a new update");
      expect(unasked).toContain("No update yet");
      expect(unasked).toContain("Ask for an update");
    }
  });
});

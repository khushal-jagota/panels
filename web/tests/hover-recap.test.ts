import { describe, expect, it } from "vitest";
import { recapRequestComplete } from "../src/lib/hoverRecap";
import { render } from "svelte/server";
import HoverRecap from "../src/components/HoverRecap.svelte";

describe("a requested recap", () => {
  it("finishes only when a new recap arrives", () => {
    expect(recapRequestComplete(100, 100)).toBe(false);
    expect(recapRequestComplete(null, 100)).toBe(false);

    expect(recapRequestComplete(101, 100)).toBe(true);

    expect(recapRequestComplete(101, null)).toBe(true);
  });
});

it("opens a recap file separately from the request button", () => {
  const { body } = render(HoverRecap, { props: {
    recap: "[Read](/files/managers/m_demo/artifacts/report.html)", updatedAt: null,
    lines: 3, target: { kind: "manager", id: "m_demo" }, hold: false
  } });
  expect(body).toContain('href="#/preview?');
  expect(body).toContain("data-request-recap-action");
  expect(body.match(/<button[^>]*>.*?<\/button>/s)?.[0]).not.toContain("<a ");
});

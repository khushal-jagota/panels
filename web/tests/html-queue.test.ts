// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { queueHtml } from "../src/lib/proposalCard/htmlQueue";

const MB = 1_000_000;
const sizes: Record<string, number> = { film: 14 * MB, evidence: 3 * MB, widget: 10, table: 25 * MB, broken: 5 };
const part = 1 * MB;
const realTimeout = globalThis.setTimeout;
const reads: string[] = [];
vi.mock("../src/lib/api", () => ({
  fetchJson: async (path: string) => {
    const [address, from] = path.split(/\?[^=]*=/) as [string, string];
    reads.push(address);
    if (address === "broken") throw new Error("lost");
    const length = Math.min(part, sizes[address]! - Number(from));
    return { base64: btoa("x".repeat(length)), size: sizes[address], version: "1" };
  },
}));

beforeEach(() => { vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance", "requestAnimationFrame"] }); });
afterEach(() => { vi.useRealTimers(); });

// Risk: a large page holds back the text or a small page, or stops the app while the person types.
// Gap: a browser check shows one order on one machine, and no test controls the clock.
it("loads small pages first, one at a time, and shows a page only in a quiet moment", async () => {
  const shown: string[] = [];
  let answer = () => {};
  const queue = (address: string) => queueHtml({ address, element: () => document.body,
    show: () => { shown.push(address); return new Promise((resolve) => { answer = resolve; }); },
    fail: () => { shown.push(`${address} failed`); } });
  const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms);
  const settle = async () => { for (let i = 0; i < 60; i += 1) { await new Promise((resolve) => realTimeout(resolve)); await pass(1); } };

  const film = queue("film");
  queue("table"); queue("broken"); queue("evidence"); queue("widget");
  expect(reads).toEqual([]);
  dispatchEvent(new Event("keydown"));
  await settle();
  // The person typed 60 ms ago. The small page is here, but it waits.
  expect(shown).toEqual(["broken failed"]);
  expect(reads.filter((one) => one === "film")).toHaveLength(1);
  await pass(300); await settle();
  expect(shown).toEqual(["broken failed", "widget"]);
  // The next page waits for the answer of this one.
  await pass(5000);
  expect(shown).toHaveLength(2);

  answer(); await settle();
  expect(shown.at(-1)).toBe("evidence");
  // Full screen puts a page ahead of the order, also while the person types.
  film.first(); dispatchEvent(new Event("keydown"));
  answer(); await settle();
  expect(shown.at(-1)).toBe("film");
  answer(); await pass(300); await settle();
  expect(shown.at(-1)).toBe("table");
  answer();
});

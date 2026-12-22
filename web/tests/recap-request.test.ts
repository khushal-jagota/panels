// Risk: a recap request with no answer possibly arrived. A second press then sends the agent a
// second prompt. The block must hold on every button for that agent, and it must end.
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { render } from "svelte/server";
import HoverRecap from "../src/components/HoverRecap.svelte";
import RequestRecapAction from "../src/components/RequestRecapAction.svelte";
import { PlannerFetchError } from "../src/lib/api";
import { mutateJson } from "../src/lib/mutate";
import { RECAP_AWAIT_LIMIT_MS } from "../src/lib/pageHeader/config";
import { requestRecap, unansweredRecapNote, type RecapTarget } from "../src/lib/recapRequest";

vi.mock("../src/lib/mutate", () => ({ mutateJson: vi.fn() }));
beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.runAllTimers(); vi.useRealTimers(); });

const button = (html: string) => /<button[^>]*data-request-recap-action[^>]*>/.exec(html)![0];
const buttons = (target: RecapTarget, updatedAt: number) => [
  render(HoverRecap, { props: { recap: "Working.", updatedAt, lines: 3, target, hold: false } }).body,
  render(RequestRecapAction, { props: { ...target, updatedAt } }).body,
];

it.each([
  ["a lost connection", () => Promise.reject(new PlannerFetchError("No connection.", "network"))],
  ["an uncertain delivery", () => Promise.resolve({ fate: "uncertain" })],
])("blocks both buttons after %s until a new recap arrives", async (_name, answer) => {
  const target = { kind: "ticket", id: "t_00000001" } as const;
  vi.mocked(mutateJson).mockImplementation(answer as never);
  for (const html of buttons(target, 100)) expect(button(html)).not.toContain('aria-disabled="true"');
  expect(await requestRecap(target, 100)).toEqual({ sent: false, note: null });
  for (const html of buttons(target, 100)) {
    expect(button(html)).toContain('aria-disabled="true"');
    expect(html).toContain(unansweredRecapNote(target, 100)!);
  }
  // Another agent's button stays free, and so does this one once a newer recap shows.
  expect(unansweredRecapNote({ kind: "ticket", id: "t_00000002" }, 100)).toBeNull();
  for (const html of buttons(target, 101)) expect(button(html)).not.toContain('aria-disabled="true"');
});

it("ends the block with the wait for a recap, on a screen that does not know the recap's time", async () => {
  const target = { kind: "manager", id: "m_00000001" } as const;
  vi.mocked(mutateJson).mockResolvedValue({ fate: "uncertain" });
  await requestRecap(target, undefined);
  expect(unansweredRecapNote(target, 500)).not.toBeNull();
  vi.advanceTimersByTime(RECAP_AWAIT_LIMIT_MS);
  expect(unansweredRecapNote(target, undefined)).toBeNull();
});

it("gives the server's reason and permits another try when the server did not send it", async () => {
  const target = { kind: "chief", id: "chief" } as const;
  vi.mocked(mutateJson).mockResolvedValue({ fate: "suppressed", reason: "Staff are paused" });
  expect(await requestRecap(target, 100)).toEqual({ sent: false, note: "not sent · Staff are paused" });
  expect(unansweredRecapNote(target, 100)).toBeNull();
});

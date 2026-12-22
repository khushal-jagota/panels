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

it("blocks both buttons after a request with no answer, until a new recap arrives", async () => {
  const lostConnection = () => Promise.reject(new PlannerFetchError("No connection.", "network"));
  const uncertainDelivery = () => Promise.resolve({ fate: "uncertain" });
  for (const [id, answer] of [["t_00000001", lostConnection], ["t_00000002", uncertainDelivery]] as const) {
    const target = { kind: "ticket", id } as const;
    vi.mocked(mutateJson).mockImplementation(answer as never);
    // The request about another Ticket does not block this one.
    for (const html of buttons(target, 100)) expect(button(html)).not.toContain('aria-disabled="true"');
    expect(await requestRecap(target, 100)).toEqual({ sent: false, note: null });
    for (const html of buttons(target, 100)) {
      expect(button(html)).toContain('aria-disabled="true"');
      expect(html).toContain(unansweredRecapNote(target, 100)!);
    }
    for (const html of buttons(target, 101)) expect(button(html)).not.toContain('aria-disabled="true"');
  }
});

it("ends the block with the wait for a recap, and never starts one when the server gave an answer", async () => {
  const target = { kind: "manager", id: "m_00000001" } as const;
  vi.mocked(mutateJson).mockResolvedValue({ fate: "uncertain" });
  // A Review card does not know when the recap was written, so only the time ends its block.
  await requestRecap(target, undefined);
  expect(unansweredRecapNote(target, 500)).not.toBeNull();
  vi.advanceTimersByTime(RECAP_AWAIT_LIMIT_MS);
  expect(unansweredRecapNote(target, undefined)).toBeNull();

  vi.mocked(mutateJson).mockResolvedValue({ fate: "suppressed", reason: "Staff are paused" });
  expect(await requestRecap(target, 100)).toEqual({ sent: false, note: "not sent · Staff are paused" });
  expect(unansweredRecapNote(target, 100)).toBeNull();
});

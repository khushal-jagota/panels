import { describe, expect, it } from "vitest";
import { PlannerFetchError } from "../src/lib/api";
import { createOptimisticSwitch, toggleOptimistically } from "../src/lib/settings/optimisticSwitch";

describe("a switch that saves at once", () => {
  const failure = "Could not save. Panels did not change this notification.";

  it("moves at once and stays when the save succeeds", async () => {
    const state = createOptimisticSwitch(false);
    let release!: () => void;
    const saving = toggleOptimistically(state, true, () => new Promise<void>(resolve => (release = resolve)), failure, () => false);
    expect(state.shown).toBe(true);
    release();
    await saving;
    expect(state).toMatchObject({ shown: true, error: null });
  });

  // Risk: Dangerous mode says that it did not change, when the save landed and only its answer got lost.
  it("moves back, and says that nothing changed only when the server refused", async () => {
    const state = createOptimisticSwitch(true);
    const failWith = (error: Error) => toggleOptimistically(state, false, () => Promise.reject(error), failure, () => true);
    await failWith(new PlannerFetchError("Not allowed.", "validation", { status: 422 }));
    expect(state).toMatchObject({ shown: true, error: `${failure} Not allowed.` });
    for (const lost of [new PlannerFetchError("The server did not answer.", "network"), new PlannerFetchError("HTTP 502", "http_error", { status: 502 })]) {
      await failWith(lost);
      expect(state).toMatchObject({ shown: true, error: "The server did not answer. The change can still be saved." });
    }
    await toggleOptimistically(state, false, () => Promise.resolve(), failure, () => true);
    expect(state).toMatchObject({ shown: false, error: null });
  });

  it("moves back to the saved value when two quick presses both fail", async () => {
    const state = createOptimisticSwitch(false);
    let rejectFirst!: (error: Error) => void;
    const first = toggleOptimistically(state, true, () => new Promise((_, reject) => (rejectFirst = reject)), failure, () => false);
    const second = toggleOptimistically(state, false, () => Promise.reject(new Error("offline")), failure, () => false);
    rejectFirst(new Error("offline"));
    await Promise.all([first, second]);
    expect(state.shown).toBe(false);
  });

  it("does not let an older failed press undo a newer one", async () => {
    const state = createOptimisticSwitch(false);
    let rejectFirst!: (error: Error) => void;
    const first = toggleOptimistically(state, true, () => new Promise((_, reject) => (rejectFirst = reject)), failure, () => false);
    const second = toggleOptimistically(state, false, () => Promise.resolve(), failure, () => false);
    await second;
    rejectFirst(new Error("late"));
    await first;
    expect(state).toMatchObject({ shown: false, error: null });
  });
});

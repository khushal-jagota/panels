import { describe, expect, it } from "vitest";
import { ThreadController } from "../src/components/conversation/viewport/threadController.svelte";
import { transcriptHidden } from "../src/components/conversation/viewport/placement";

describe("where a placed thread belongs", () => {
  it("keeps a native scroll when the canceled animation ends before the wheel moves", () => {
    const thread = new ThreadController(() => false);
    const saved = thread.captureIntent();
    thread.startGesture("up", 599);
    expect(saved()).toBe(false);
    // The browser has moved before it delivers the first scroll event.
    thread.startGesture("up", 149);
    thread.scrollEnd();
    thread.scroll(149, 599, false);
    expect(thread.layout(false)).toBe("stay");
    expect(thread.showLatest(false, 450, 600, true)).toBe(true);
    thread.startGesture("down", 149);
    thread.scroll(599, 599, true);
    expect(thread.layout(false)).toBe("newest");
  });
  it("keeps only a fresh send in place while the dock opens", () => {
    const thread = new ThreadController(() => false);
    thread.send("question");
    expect(thread.layout(false)).toBe("dock");
    thread.open(false);
    expect(thread.layout(false)).toBe("newest");
  });
  it("holds the first line of a tall send until a reply arrives", () => {
    const thread = new ThreadController(() => true);
    thread.send("question");
    thread.measureQuestion(true, 890, 650, 0, "none");
    thread.startGesture("either", 0);
    thread.scroll(0, 100, false);
    thread.settled(thread.question!);
    thread.measureQuestion(true, 890, 650, 0, "presenting");
    expect(thread.layout(false)).toBe("question");
    thread.measureQuestion(true, 890, 650, 0, "ready");
    expect(thread.layout(false)).toBe("newest");
  });
  it("keeps following when a steer goes into a reply that already fills the view", () => {
    const thread = new ThreadController(() => false);
    thread.send("steer");
    thread.measureQuestion(false, 90, 650, 0, "presenting");
    expect(thread.question).toBeNull();
    expect(thread.layout(false)).toBe("newest");
    thread.open(true);
    thread.send("steer from history");
    thread.measureQuestion(false, 90, 650, 0, "presenting");
    expect(thread.question?.phase).toBe("sliding");
  });
  it("restores only a deliberate history position after a view switch", () => {
    const thread = new ThreadController(() => false);
    thread.send("question");
    thread.measureQuestion(false, 90, 500, 42, "none");
    thread.settled(thread.question!);
    expect(thread.layout(false)).toBe("question");
    thread.open(thread.history);
    expect(thread.layout(false)).toBe("newest");
    thread.open(true);
    expect(thread.layout(false)).toBe("stay");
  });
  it("retains the newest target when a second reply exceeds the line budget", () => {
    const thread = new ThreadController(() => false);
    const input = {focus:false, reply:false, awaitingBody:false, distance:314, arrival:314};
    expect(thread.layout(true)).toBe("stay");
    expect(thread.movement(input)).toBe("line");
    expect(thread.movement({...input, distance:384})).toBe("newest");
    expect(thread.layout(false)).toBe("newest");
    expect(thread.showLatest(false, 384, 500, true)).toBe(false);
  });
});

describe("the hidden transcript", () => {
  const unplaced = { placementReady: false, entryPhase: "idle", newOutgoing: false, history: true };
  it("hides an unplaced thread, even when a new send is in it", () => {
    expect(transcriptHidden({ ...unplaced, newOutgoing: true })).toBe(true);
  });
  it("shows the first send of a conversation with no history at once", () => {
    expect(transcriptHidden({ ...unplaced, newOutgoing: true, history: false })).toBe(false);
  });
  it("shows a placed thread, and hides it while its reader loads", () => {
    expect(transcriptHidden({ ...unplaced, placementReady: true })).toBe(false);
    expect(transcriptHidden({ ...unplaced, placementReady: true, entryPhase: "loading" })).toBe(true);
  });
});

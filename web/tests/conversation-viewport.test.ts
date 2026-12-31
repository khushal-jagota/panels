import { describe, expect, it } from "vitest";
import { ThreadController } from "../src/components/conversation/viewport/threadController.svelte";
import { transcriptHidden } from "../src/components/conversation/viewport/placement";

describe("where a placed thread belongs", () => {
  const rest = { atEnd: false, inPage: false, rowsLeft: false };
  const end = { ...rest, atEnd: true };
  it("holds a view that a person moved up, and follows again from the end", () => {
    const thread = new ThreadController(() => false);
    const saved = thread.captureIntent();
    thread.wrote(599, 599);
    // New text and the person's scroll arrive in one read.
    thread.read(500, 640, rest);
    expect(saved()).toBe(false);
    expect(thread.layout(false)).toBe("stay");
    expect(thread.showLatest(false, 140, 600, true)).toBe(true);
    // A shorter thread brings the end to the view. The person did not go there.
    thread.read(500, 500, end);
    expect(thread.layout(false)).toBe("stay");
    thread.read(480, 500, rest);
    thread.read(500, 500, end);
    expect(thread.layout(false)).toBe("newest");
  });
  it("adds up a scroll of less than half a pixel at a time", () => {
    const thread = new ThreadController(() => false);
    thread.wrote(599, 599);
    for (const top of [598.7, 598.4]) thread.read(top, 599, rest);
    expect(thread.layout(false)).toBe("stay");
  });
  it("follows when the browser lowers the view because rows left", () => {
    const thread = new ThreadController(() => false);
    thread.wrote(2964, 2964);
    // The status row leaves at the end of a turn. Then the gap of the last row returns.
    thread.read(2924, 2940, { ...rest, rowsLeft: true });
    expect(thread.layout(false)).toBe("newest");
    // The thread gets shorter and stays so.
    thread.read(2900, 2900, end);
    expect(thread.layout(false)).toBe("newest");
  });
  it("holds while a person works in a page, also at the end", () => {
    const thread = new ThreadController(() => false);
    thread.wrote(599, 599);
    thread.read(599, 599, { ...end, inPage: true });
    expect(thread.layout(false)).toBe("stay");
    thread.read(599, 599, end);
    expect(thread.layout(false)).toBe("newest");
    thread.read(599, 599, { ...end, inPage: true });
    thread.read(599, 700, { ...rest, inPage: true });
    thread.read(599, 700, rest);
    expect(thread.layout(false)).toBe("stay");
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
    thread.wrote(0, 100);
    thread.read(0, 100, rest);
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

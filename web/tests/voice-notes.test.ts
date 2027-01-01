import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { VoiceCaptureDeps, VoiceRecorderLike } from "../src/lib/conversation/voiceCapture";
import { closeDatabases, refuseDatabase, tabStorage } from "./support/tabStorage";

const KEY = "owner:manager:one";
let answers: { resolve: (transcript: string) => void; reject: (error: Error) => void }[];
let microphoneOn: boolean;

/** The page as a reload leaves it: new code memory, the same tab storage. */
async function page() {
  vi.resetModules();
  answers = [];
  microphoneOn = false;
  const deps: Partial<VoiceCaptureDeps> = {
    getStream: async () => { microphoneOn = true; return { getTracks: () => [{ stop: () => { microphoneOn = false; } }] }; },
    makeRecorder: () => {
      const recorder: VoiceRecorderLike = {
        start: () => {}, ondataavailable: null, onstop: null, onerror: null,
        stop: () => { recorder.ondataavailable?.({ data: new Blob(["sound"], { type: "audio/webm" }) }); recorder.onstop?.(); }
      };
      return recorder;
    },
    now: () => 1000, startTicker: () => () => {}, acquireWakeLock: () => () => {}, openMeter: () => null,
    transcribe: () => new Promise((resolve, reject) => { answers.push({ resolve: transcript => resolve({ transcript }), reject }); })
  };
  const notes = await import("../src/lib/conversation/voiceNotes.svelte");
  const { textDraft } = await import("../src/lib/conversation/composerDraft");
  return { ...notes, deps, note: notes.voiceNoteFor(KEY, deps), draft: textDraft(KEY) };
}
const answered = () => vi.waitFor(() => expect(answers).toHaveLength(1));

beforeEach(() => {
  tabStorage();
  const events = new EventTarget();
  Object.assign(window, { addEventListener: events.addEventListener.bind(events),
    removeEventListener: events.removeEventListener.bind(events), dispatchEvent: events.dispatchEvent.bind(events) });
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

it("ends a recording after its last box leaves, and puts its words in the saved draft", async () => {
  vi.useFakeTimers();
  const joins = await page();
  const { note, draft, VOICE_LEAVE_WAIT_MS } = joins;
  draft.text = "Typed.";
  const leaveFirst = note.show({});
  await note.capture.startRecording();
  leaveFirst();
  await vi.advanceTimersByTimeAsync(VOICE_LEAVE_WAIT_MS - 1);
  const leaveSecond = note.show({});
  await vi.advanceTimersByTimeAsync(VOICE_LEAVE_WAIT_MS);
  expect(note.state.phase, "a move between two views").toBe("recording");
  leaveSecond();
  await vi.advanceTimersByTimeAsync(VOICE_LEAVE_WAIT_MS);
  expect(microphoneOn).toBe(false);
  await answered();
  answers[0].resolve("Spoken.");
  await vi.waitFor(() => expect(draft.text).toBe("Typed. Spoken."));

  // Risk: the box of a new message joins the owner's box while it records, and the recording ends or its words go away.
  const { voiceNoteFor, noteInBox, gatherLateVoiceNotes, deps } = joins;
  const { lateDraftKey } = await import("../src/lib/outbox/drafts");
  const late = voiceNoteFor(lateDraftKey(KEY, 7), deps);
  const leaveLate = late.show({});
  await late.capture.startRecording();
  void gatherLateVoiceNotes(KEY, []);
  await vi.advanceTimersByTimeAsync(VOICE_LEAVE_WAIT_MS / 2);
  expect(noteInBox(KEY), "a box on screen keeps its recording").toBe(note);
  leaveLate();
  void gatherLateVoiceNotes(KEY, []);
  await vi.waitFor(() => expect(noteInBox(KEY)).toBe(late));
  const leaveOne = noteInBox(KEY).show({});
  await vi.advanceTimersByTimeAsync(VOICE_LEAVE_WAIT_MS);
  expect([late.state.phase, microphoneOn]).toEqual(["recording", true]);
  late.capture.stopRecording();
  await vi.waitFor(() => expect(answers).toHaveLength(2));
  answers[1].resolve("Still here.");
  await vi.waitFor(() => expect(draft.text).toBe("Typed. Spoken. Still here."));
  expect(noteInBox(KEY)).toBe(note);
  leaveOne();
});

it("keeps a failed note through a reload until Retry or Cancel, and never past them", async () => {
  const before = await page();
  await before.note.capture.startRecording();
  before.note.capture.stopRecording();
  await answered();
  answers[0].resolve("  ");
  await vi.waitFor(() => expect(before.note.state).toMatchObject({ phase: "failed", reason: "No speech heard." }));
  await before.keepVoiceNotesForReload();

  const after = await page();
  await after.note.start();
  expect(after.note.state, "a new recording does not replace it").toMatchObject({ phase: "failed" });
  after.note.capture.retry();
  await answered();
  answers[0].resolve("Spoken.");
  await vi.waitFor(() => expect(after.draft.text).toBe("Spoken."));
  await vi.waitFor(() => expect(window.sessionStorage.length - Number(!!sessionStorage.getItem("panels.restart-fields")), "only the draft stays").toBe(1));
  const { recallVoiceRecording } = await import("../src/lib/outbox/draftPieces");
  expect(await recallVoiceRecording(KEY)).toBeNull();

  const imported = after.voiceNoteFor("memory:voice", after.deps);
  const review = { text: "" };
  imported.show({ draft: review });
  await imported.transcribeFile(new File(["invented sound"], "note.webm", { type: "audio/webm" }));
  await vi.waitFor(() => expect(answers).toHaveLength(2));
  answers[1].reject(new Error("Set up voice transcription."));
  await vi.waitFor(() => expect(imported.state.phase).toBe("failed"));
  await vi.waitFor(async () => expect(await recallVoiceRecording("memory:voice")).toBeTruthy());
  imported.capture.retry();
  await vi.waitFor(() => expect(answers).toHaveLength(3));
  answers[2].resolve("Um, blue.  Blue.");
  await vi.waitFor(() => expect(review.text).toBe("Um, blue.  Blue."));
  await vi.waitFor(async () => expect(await recallVoiceRecording("memory:voice")).toBeNull());

  // Risk: a late message has a box of its own. A reload leaves only the owner's box, so a recording
  // saved for the late box would stay in the browser unseen.
  {
    const before = await page();
    const { lateDraftKey } = await import("../src/lib/outbox/drafts");
    const late = lateDraftKey(KEY, 7), live = lateDraftKey(KEY, 9);
    for (const key of [KEY, late, live]) {
      const { capture } = before.voiceNoteFor(key, before.deps);
      await capture.startRecording();
      capture.stopRecording();
    }
    await vi.waitFor(() => expect(answers).toHaveLength(3));
    answers.forEach(({ reject }) => reject(new Error("offline")));
    await before.keepVoiceNotesForReload();
    const voices = () => [...Array(sessionStorage.length).keys()].map(index => sessionStorage.key(index)!).filter(key => key.includes(".voice:"));
    await vi.waitFor(() => expect(voices()).toHaveLength(3));

    const after = await page();
    const { gatherLateDrafts } = await import("../src/lib/review/lateDrafts");
    await gatherLateDrafts({ kind: "manager", id: "one" }, [9]);
    await gatherLateDrafts({ kind: "manager", id: "one" }, [9]);
    await vi.waitFor(() => expect(after.note.state.phase).toBe("failed"));
    after.note.capture.retry();
    await answered();
    answers[0].resolve("First.");
    await vi.waitFor(() => expect(after.draft.text).toBe("First."));
    await vi.waitFor(() => expect(after.note.state, "the late recording follows").toMatchObject({ phase: "failed", reason: expect.stringContaining("another recording") }));
    after.note.capture.retry();
    await vi.waitFor(() => expect(answers).toHaveLength(2));
    answers[1].resolve("Second.");
    await vi.waitFor(() => expect(after.draft.text).toBe("First. Second."));
    await vi.waitFor(() => expect(voices(), "only the box on screen keeps its recording").toEqual([expect.stringContaining(live)]));
    await after.note.start();
    expect(after.note.state.phase).toBe("recording");
    after.note.capture.cancel();
  }
});

it("ends a recording before Regular Staff reloads the page, and stops the reload when its sound cannot be saved", async () => {
  const saved = await page();
  const asks = () => !window.dispatchEvent(new Event("beforeunload", { cancelable: true }));
  const other = saved.voiceNoteFor("owner:manager:two", saved.deps);
  await other.capture.startRecording();
  await saved.note.capture.startRecording();
  other.capture.cancel();
  expect(asks(), "another recording still runs").toBe(true);
  let permit!: () => void;
  const late = saved.voiceNoteFor("owner:manager:three", { ...saved.deps,
    getStream: () => new Promise(resolve => { permit = () => resolve({ getTracks: () => [{ stop: () => {} }] }); }) });
  const asked = late.capture.startRecording();
  await saved.keepVoiceNotesForReload();
  expect(microphoneOn).toBe(false);
  expect(asks()).toBe(false);
  permit();
  await asked;
  expect(late.state.phase, "a late permission").toBe("idle");
  const after = await page();
  await vi.waitFor(() => expect(after.note.state.phase).toBe("failed"));
  after.note.capture.cancel();

  await after.note.capture.startRecording();
  closeDatabases();
  const allow = refuseDatabase();
  await expect(after.keepVoiceNotesForReload()).rejects.toThrow("could not be saved");
  allow();
  await after.keepVoiceNotesForReload();
});

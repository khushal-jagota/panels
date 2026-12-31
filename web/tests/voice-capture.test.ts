import { afterEach, describe, expect, it, vi } from "vitest";
import { createVoiceCapture, joinSpokenWords, postVoiceTranscription, voiceFailureText, VOICE_LEVEL_HISTORY, type VoiceCaptureDeps, type VoiceRecorderLike, type VoiceTranscriptionResult } from "../src/lib/conversation/voiceCapture";

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

function fixture() {
  const uploads: { body: Parameters<VoiceCaptureDeps["transcribe"]>[0]; signal: AbortSignal; answer: ReturnType<typeof deferred<VoiceTranscriptionResult>> }[] = [];
  const transcript = vi.fn();
  const stopTrack = vi.fn();
  const stopTicker = vi.fn();
  const releaseWakeLock = vi.fn();
  const recorders: VoiceRecorderLike[] = [];
  /** What the browser does when a recorder ends, asked or not. */
  const endRecorder = (recorder: VoiceRecorderLike, words = "recorded words") => {
    recorder.ondataavailable?.({ data: new Blob([words], { type: "audio/webm" }) });
    recorder.onstop?.();
  };
  const makeRecorder = () => {
    const recorder: VoiceRecorderLike = {
      mimeType: "audio/webm", start: vi.fn(), ondataavailable: null, onstop: null, onerror: null,
      stop: vi.fn(() => endRecorder(recorder))
    };
    recorders.push(recorder);
    return recorder;
  };
  const getStream = vi.fn(async () => ({ getTracks: () => [{ stop: stopTrack }] }));
  const capture = createVoiceCapture({ onState: vi.fn(), onTranscript: transcript }, {
    getStream, makeRecorder, now: () => 1000,
    startTicker: () => stopTicker, acquireWakeLock: () => releaseWakeLock,
    transcribe: (body, signal) => {
      const answer = deferred<VoiceTranscriptionResult>();
      uploads.push({ body, signal, answer });
      return answer.promise;
    }
  });
  const finishRecording = async () => {
    await capture.startRecording();
    capture.stopRecording();
    await vi.waitFor(() => expect(uploads).toHaveLength(1));
  };
  return { capture, getStream, recorders, endRecorder, uploads, transcript, stopTrack, stopTicker, releaseWakeLock, finishRecording };
}

describe("voice capture refusal and abandonment", () => {
  it("reports denied microphone access and clears the error on a deliberate retry", async () => {
    const f = fixture();
    f.getStream.mockRejectedValueOnce(new DOMException("Permission denied", "NotAllowedError"));
    await f.capture.startRecording();
    expect(f.capture.state()).toEqual({ phase: "idle", startError: "denied" });
    expect(f.uploads).toEqual([]);
    expect(f.transcript).not.toHaveBeenCalled();
    await f.capture.startRecording();
    expect(f.capture.state()).toEqual({ phase: "recording", elapsedMs: 0 });
    f.capture.cancel();
    expect(f.stopTrack).toHaveBeenCalledTimes(1);
  });

  it("retains refused audio and retries the identical payload without another microphone read", async () => {
    const f = fixture();
    await f.finishRecording();
    f.uploads[0].answer.reject(new Error("Transcription refused"));
    await vi.waitFor(() => expect(f.capture.state().phase).toBe("failed"));
    expect(f.capture.state()).toMatchObject({ reason: "Transcription refused" });
    expect(f.transcript).not.toHaveBeenCalled();
    f.capture.retry();
    await vi.waitFor(() => expect(f.uploads).toHaveLength(2));
    expect(f.uploads[1].body).toEqual({ audio: "cmVjb3JkZWQgd29yZHM=", media_type: "audio/webm" });
    expect(f.uploads[1].body).toEqual(f.uploads[0].body);
    expect(f.getStream).toHaveBeenCalledTimes(1);
    f.uploads[1].answer.resolve({ transcript: "  Kept draft words  " });
    await vi.waitFor(() => expect(f.transcript).toHaveBeenCalledExactlyOnceWith("Kept draft words", {
      blob: expect.any(Blob), mediaType: "audio/webm", keptMs: 0
    }));
    expect(await f.transcript.mock.calls[0][1].blob.text()).toBe("recorded words");
    expect(f.capture.state()).toEqual({ phase: "idle" });
    expect(f.stopTrack).toHaveBeenCalledTimes(1);
    expect(f.stopTicker).toHaveBeenCalledTimes(1);
    expect(f.releaseWakeLock).toHaveBeenCalledTimes(1);
  });

  it("cancel rejects a late transcript without poisoning the next recording", async () => {
    const f = fixture();
    await f.finishRecording();
    f.capture.cancel();
    expect(f.uploads[0].signal.aborted).toBe(true);
    expect(f.capture.state()).toEqual({ phase: "idle" });
    f.uploads[0].answer.resolve({ transcript: "Must not enter the draft" });
    await Promise.resolve();
    expect(f.transcript).not.toHaveBeenCalled();
    await f.capture.startRecording();
    expect(f.capture.state().phase).toBe("recording");
    f.capture.cancel();
  });
});

describe("a recording that its message box does not end", () => {
  it("cancel or leave before the permission arrives stops the microphone when it does", async () => {
    for (const action of ["cancel", "leave"] as const) {
      const f = fixture();
      const permission = deferred<Awaited<ReturnType<typeof f.getStream>>>();
      f.getStream.mockReturnValueOnce(permission.promise);
      const started = f.capture.startRecording();
      f.capture[action]();
      permission.resolve({ getTracks: () => [{ stop: f.stopTrack }] });
      await started;
      expect(f.stopTrack, action).toHaveBeenCalledTimes(1);
      expect(f.recorders).toEqual([]);
      expect(f.capture.state()).toEqual({ phase: "idle" });
    }
  });

  it("transcribes the words so far when the recorder ends by itself", async () => {
    const f = fixture();
    await f.capture.startRecording();
    f.endRecorder(f.recorders[0]);
    expect(f.capture.state().phase).toBe("transcribing");
    await vi.waitFor(() => expect(f.uploads).toHaveLength(1));
    f.uploads[0].answer.resolve({ transcript: "Words before the headset left" });
    await vi.waitFor(() => expect(f.transcript).toHaveBeenCalledExactlyOnceWith("Words before the headset left", {
      blob: expect.any(Blob), mediaType: "audio/webm", keptMs: 0
    }));
    expect(await f.transcript.mock.calls[0][1].blob.text()).toBe("recorded words");
    expect(f.stopTrack).toHaveBeenCalledTimes(1);
    expect(f.stopTicker).toHaveBeenCalledTimes(1);
    expect(f.releaseWakeLock).toHaveBeenCalledTimes(1);
  });

  it("ends the recording when the recorder gives an error or is asked to stop, and never says that it stopped", async () => {
    const f = fixture();
    await f.capture.startRecording();
    vi.useFakeTimers();
    try {
      f.recorders[0].onerror?.();
      expect(f.stopTrack).toHaveBeenCalledTimes(1);
      f.recorders[0].ondataavailable?.({ data: new Blob(["words before the error"], { type: "audio/webm" }) });
      vi.runAllTimers();
    } finally {
      vi.useRealTimers();
    }
    await vi.waitFor(() => expect(f.uploads).toHaveLength(1));
    expect(atob(f.uploads[0].body.audio)).toBe("words before the error");

    const silent = fixture();
    await silent.capture.startRecording();
    silent.recorders[0].stop = vi.fn();
    vi.useFakeTimers();
    try {
      silent.capture.leave();
      vi.runAllTimers();
    } finally {
      vi.useRealTimers();
    }
    expect(silent.stopTrack).toHaveBeenCalledTimes(1);
    await vi.waitFor(() => expect(silent.uploads).toHaveLength(1));
  });

  it("keeps the late end of a cancelled recording away from the next one", async () => {
    const f = fixture();
    await f.capture.startRecording();
    f.recorders[0].stop = vi.fn();
    f.capture.cancel();
    const nextTrack = vi.fn();
    f.getStream.mockResolvedValueOnce({ getTracks: () => [{ stop: nextTrack }] });
    await f.capture.startRecording();
    f.endRecorder(f.recorders[0], "cancelled words");
    expect(nextTrack).not.toHaveBeenCalled();
    expect(f.capture.state().phase).toBe("recording");
    f.capture.stopRecording();
    await vi.waitFor(() => expect(f.uploads).toHaveLength(1));
    expect(atob(f.uploads[0].body.audio)).toBe("recorded words");
  });
});

describe("why a transcription failed", () => {
  afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

  it("shows the server's reason, and says that the recording is kept after every failure", async () => {
    const failure = async (answer: Response) => {
      vi.stubGlobal("fetch", vi.fn(async () => answer));
      const capture = createVoiceCapture({ onState: vi.fn(), onTranscript: vi.fn() }, {
        getStream: async () => ({ getTracks: () => [] }),
        makeRecorder: () => {
          const recorder: VoiceRecorderLike = { start: vi.fn(), stop: () => recorder.onstop?.(), ondataavailable: null, onstop: null, onerror: null };
          return recorder;
        },
        startTicker: () => () => {}, acquireWakeLock: () => () => {},
        transcribe: postVoiceTranscription
      });
      await capture.startRecording();
      capture.stopRecording();
      await vi.waitFor(() => expect(capture.state().phase).toBe("failed"));
      const state = capture.state();
      if (state.phase !== "failed") throw new Error("The transcription did not fail.");
      return voiceFailureText(state);
    };
    expect(await failure(Response.json({ detail: 'voice needs a key. Add a key with the name "Voice transcription" in Settings, Connections' }, { status: 501 }))).toBe(
      'Transcription failed. Voice needs a key. Add a key with the name "Voice transcription" in Settings, Connections. The recording is kept.'
    );
    expect(await failure(Response.json({ detail: "a voice clip is too large" }, { status: 422 }))).toBe(
      "Transcription failed. A voice clip is too large. The recording is kept."
    );
    expect(await failure(Response.json({ detail: "The transcription took too long. Try again." }, { status: 504 }))).toBe(
      "Transcription failed. The transcription took too long. Try again. The recording is kept."
    );
    expect(await failure(Response.json({ error: { code: "executor_offline", message: "The home is busy." } }, { status: 503 }))).toBe(
      "Transcription failed. The home is busy. The recording is kept."
    );
    // What Chromium gives when the time limit ends an answer part-way.
    const cutOff = Object.assign(new Response(null), { text: () => Promise.reject(new DOMException("The user aborted a request.", "AbortError")) });
    expect(await failure(cutOff)).toBe(
      "Transcription failed. The server did not answer in time. The recording is kept."
    );

    // A slow upload must leave time for the answer, even without progress events.
    vi.useFakeTimers();
    let held = deferred<Response>();
    vi.stubGlobal("fetch", (_path: string, { signal }: RequestInit) => {
      const answer = held;
      signal!.addEventListener("abort", () => answer.reject(signal!.reason));
      return answer.promise;
    });
    const slow = postVoiceTranscription({ audio: "A".repeat(3_750_000), media_type: "audio/webm" });
    await vi.advanceTimersByTimeAsync(80_000);
    held.resolve(Response.json({ transcript: "Long note" }));
    expect(await slow).toEqual({ transcript: "Long note" });

    held = deferred<Response>();
    const short = postVoiceTranscription({ audio: "YQ==", media_type: "audio/webm" });
    const timeout = expect(short).rejects.toThrow("The server did not answer in time.");
    await vi.advanceTimersByTimeAsync(26_000);
    await timeout;
  });
});

it("joins spoken words to a draft with one space, and keeps a closed code block closed", () => {
  expect(joinSpokenWords("Typed words. \n", "Spoken words.")).toBe("Typed words. Spoken words.");
  expect(joinSpokenWords("  ", "Spoken words.")).toBe("Spoken words.");
  expect(joinSpokenWords("Look:\n```ts\nrun();\n```", "Then stop.")).toBe("Look:\n```ts\nrun();\n```\nThen stop.");
  expect(joinSpokenWords("```\nrun();", "stop();")).toBe("```\nrun(); stop();");
});

describe("voice level bars", () => {
  it("records recent loudness while a meter listens, and closes it when the take ends", async () => {
    let tick: () => void = () => {};
    const close = vi.fn();
    const loudness = [0.2, 0.8];
    const recorder: VoiceRecorderLike = { start: vi.fn(), stop: vi.fn(), ondataavailable: null, onstop: null, onerror: null };
    const capture = createVoiceCapture({ onState: vi.fn(), onTranscript: vi.fn() }, {
      getStream: async () => ({ getTracks: () => [] }),
      makeRecorder: () => recorder,
      now: () => 0,
      startTicker: (next) => { tick = next; return () => {}; },
      acquireWakeLock: () => () => {},
      openMeter: () => ({ read: () => loudness.shift() ?? 0, close })
    });
    await capture.startRecording();
    expect(capture.state()).toEqual({ phase: "recording", elapsedMs: 0, levels: [] });
    tick();
    tick();
    expect(capture.state()).toMatchObject({ levels: [0.2, 0.8] });
    for (let index = 0; index < VOICE_LEVEL_HISTORY + 5; index += 1) tick();
    const state = capture.state();
    expect(state.phase === "recording" ? state.levels?.length : -1).toBe(VOICE_LEVEL_HISTORY);
    capture.cancel();
    expect(close).toHaveBeenCalledTimes(1);
  });
});

import { clientFetch } from "../clientIdentity";
/** One recording: the microphone, its states and its transcription. A failed transcription keeps
 *  the recording, and only an explicit cancel may discard it. `voiceNotes` gives it its draft. */

import { mutationHeaders } from "../releaseMonitor";
import { VOICE_TRANSCRIPTION_LIMIT_MS } from "../requestLimit/config";
import { RequestLimitError } from "../requestLimit/limit";
import { errorMessage } from "../ui";
import { CONVERSATION_BASE } from "./wire";

export type VoiceCaptureState =
  | { phase: "idle"; startError?: "denied" | "unavailable" }
  | { phase: "recording"; elapsedMs: number; levels?: readonly number[] }
  | { phase: "transcribing"; keptMs: number }
  | { phase: "failed"; keptMs: number; reason: string; canRetry: boolean };

export type VoiceTranscriptionBody = { audio: string; media_type: string };

export type VoiceTranscriptionResult = {
  transcript: string;
};

/** The server refuses the same recording again: too large, an unknown sound format, or no key. */
const FINAL_REFUSAL_STATUSES = [413, 422, 501];
/** After an error the recorder can still hand over its sound and stop. Wait this long for that. */
const RECORDER_ERROR_WAIT_MS = 1_000;
/** A recorder that is asked to stop hands over its sound first, and a long recording can need a moment. */
const RECORDER_STOP_WAIT_MS = 5_000;

export class VoiceTranscriptionError extends Error {
  readonly canRetry: boolean;
  constructor(message: string, canRetry = true) {
    super(message);
    this.canRetry = canRetry;
    this.name = "VoiceTranscriptionError";
  }
}

export async function postVoiceTranscription(
  body: VoiceTranscriptionBody,
  signal?: AbortSignal
): Promise<VoiceTranscriptionResult> {
  const headers = await mutationHeaders({ "Content-Type": "application/json" });
  let response: Response;
  let raw: string;
  try {
    response = await clientFetch(
      `${CONVERSATION_BASE}/voice-transcriptions`,
      {
        method: "POST",
        headers,
        body: JSON.stringify(body),
        signal
      },
      VOICE_TRANSCRIPTION_LIMIT_MS
    );
    raw = await response.text();
  } catch (error) {
    if (signal?.aborted) throw error;
    // Browsers give a plain AbortError when the time limit ends an answer part-way.
    const timedOut = error instanceof RequestLimitError
      || (error instanceof DOMException && error.name === "AbortError");
    throw new VoiceTranscriptionError(
      timedOut ? new RequestLimitError().message : "The server could not be reached."
    );
  }
  if (response.ok) {
    try {
      const parsed = JSON.parse(raw) as { transcript?: unknown };
      return {
        transcript: typeof parsed.transcript === "string" ? parsed.transcript : ""
      };
    } catch {
      throw new VoiceTranscriptionError("The server sent something that is not JSON.");
    }
  }
  throw failureFrom(raw, response.status);
}

function failureFrom(raw: string, status: number): VoiceTranscriptionError {
  let message = `The server answered ${status}.`;
  try {
    const parsed: unknown = JSON.parse(raw);
    const answer = parsed as { detail?: unknown; error?: { message?: unknown } | null } | null;
    const reason = [answer?.detail, answer?.error?.message].find(value => typeof value === "string" && value !== "");
    if (reason) message = reason as string;
  } catch {
  }
  return new VoiceTranscriptionError(message, !FINAL_REFUSAL_STATUSES.includes(status));
}

export function voiceFailureText(failure: { reason: string; canRetry: boolean }): string {
  const reason = failure.reason.charAt(0).toUpperCase() + failure.reason.slice(1);
  const sentence = /[.!?]$/.test(reason) ? reason : `${reason}.`;
  return `Transcription failed. ${sentence}${failure.canRetry ? " The recording is kept." : ""}`;
}

/** One space joins them. After a closed code block a space would open the block again. */
export function joinSpokenWords(draft: string, spoken: string): string {
  const typed = draft.trim();
  return [typed, spoken].filter(Boolean).join(endsWithClosedCodeBlock(typed) ? "\n" : " ");
}

function endsWithClosedCodeBlock(text: string): boolean {
  let open: string | null = null;
  let closedHere = false;
  for (const line of text.split("\n")) {
    closedHere = false;
    const [, fence, rest] = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line) ?? [];
    if (fence === undefined) continue;
    if (open === null) {
      if (fence.startsWith("~") || !rest.includes("`")) open = fence;
    } else if (fence.startsWith(open) && rest.trim() === "") {
      open = null;
      closedHere = true;
    }
  }
  return closedHere;
}

export function formatVoiceTime(milliseconds: number): string {
  const totalSeconds = Math.max(0, Math.floor(milliseconds / 1000));
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return `${minutes}:${seconds.toString().padStart(2, "0")}`;
}

export function voiceCaptureSupported(): boolean {
  return (
    typeof MediaRecorder !== "undefined"
    && typeof navigator !== "undefined"
    && typeof navigator.mediaDevices?.getUserMedia === "function"
  );
}

export type VoiceRecorderLike = {
  mimeType?: string;
  start: () => void;
  stop: () => void;
  ondataavailable: ((event: { data: Blob }) => void) | null;
  onstop: (() => void) | null;
  onerror: (() => void) | null;
};

export type VoiceStreamLike = {
  getTracks: () => { stop: () => void }[];
};

export type VoiceCaptureDeps = {
  getStream: () => Promise<VoiceStreamLike>;
  makeRecorder: (stream: VoiceStreamLike) => VoiceRecorderLike;
  transcribe: (
    body: VoiceTranscriptionBody,
    signal: AbortSignal
  ) => Promise<VoiceTranscriptionResult>;
  now: () => number;
  startTicker: (tick: () => void) => () => void;
  acquireWakeLock: () => () => void;
  openMeter: (stream: VoiceStreamLike) => VoiceLevelMeter | null;
};

export type VoiceLevelMeter = {
  read: () => number;
  close: () => void;
};

export const VOICE_LEVEL_HISTORY = 32;

function defaultOpenMeter(stream: VoiceStreamLike): VoiceLevelMeter | null {
  const Context = (globalThis as { AudioContext?: typeof AudioContext }).AudioContext;
  if (typeof Context !== "function") return null;
  let context: AudioContext | null = null;
  try {
    context = new Context();
    const source = context.createMediaStreamSource(stream as unknown as MediaStream);
    const analyser = context.createAnalyser();
    analyser.fftSize = 512;
    source.connect(analyser);
    void context.resume?.().catch(() => {});
    const samples = new Uint8Array(analyser.fftSize);
    const opened = context;
    return {
      read: () => {
        analyser.getByteTimeDomainData(samples);
        let sum = 0;
        for (const sample of samples) {
          const centred = (sample - 128) / 128;
          sum += centred * centred;
        }
        return Math.min(1, Math.sqrt(sum / samples.length) * 4);
      },
      close: () => {
        source.disconnect();
        void opened.close().catch(() => {});
      }
    };
  } catch {
    void context?.close().catch(() => {});
    return null;
  }
}

function defaultMakeRecorder(stream: VoiceStreamLike): VoiceRecorderLike {
  const webmSupported =
    typeof MediaRecorder.isTypeSupported === "function"
    && MediaRecorder.isTypeSupported("audio/webm");
  return new MediaRecorder(
    stream as unknown as MediaStream,
    webmSupported ? { mimeType: "audio/webm" } : undefined
  ) as unknown as VoiceRecorderLike;
}

function defaultAcquireWakeLock(): () => void {
  let released = false;
  let sentinel: { release?: () => Promise<void> } | null = null;
  const ask = (): void => {
    navigator.wakeLock
      ?.request("screen")
      .then((lock) => {
        if (released) void lock.release?.();
        else sentinel = lock;
      })
      .catch(() => {});
  };
  const onVisibility = (): void => {
    if (document.visibilityState === "visible" && !released) ask();
  };
  ask();
  document.addEventListener("visibilitychange", onVisibility);
  return () => {
    released = true;
    document.removeEventListener("visibilitychange", onVisibility);
    void sentinel?.release?.()?.catch(() => {});
  };
}

function defaultDeps(): VoiceCaptureDeps {
  return {
    getStream: () => navigator.mediaDevices.getUserMedia({ audio: true }),
    makeRecorder: defaultMakeRecorder,
    transcribe: (body, signal) => postVoiceTranscription(body, signal),
    now: () => Date.now(),
    startTicker: (tick) => {
      const timer = setInterval(tick, 100);
      return () => clearInterval(timer);
    },
    acquireWakeLock: defaultAcquireWakeLock,
    openMeter: defaultOpenMeter
  };
}

async function blobToBase64(blob: Blob): Promise<string> {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let binary = "";
  const CHUNK = 0x8000;
  for (let at = 0; at < bytes.length; at += CHUNK) {
    binary += String.fromCharCode(...bytes.subarray(at, at + CHUNK));
  }
  return btoa(binary);
}

/** A finished recording that waits for its words. */
export type VoiceRecording = { blob: Blob; mediaType: string; keptMs: number };

export type VoiceCapture = {
  state: () => VoiceCaptureState;
  startRecording: () => Promise<void>;
  stopRecording: () => void;
  cancel: () => void;
  retry: () => void;
  /** The person left: a recording ends and keeps its words, and a microphone that is still
   *  asked for does not open. */
  leave: () => void;
  /** A recording from before a reload waits here for Retry or Cancel. */
  restore: (recording: VoiceRecording, reason: string) => void;
};

export function createVoiceCapture(
  options: {
    onState: (state: VoiceCaptureState) => void;
    onTranscript: (transcript: string) => void;
    /** The recording ended, and its sound now waits for its words. */
    onRecorded?: (recording: VoiceRecording) => void;
  },
  overrides: Partial<VoiceCaptureDeps> = {}
): VoiceCapture {
  const deps: VoiceCaptureDeps = { ...defaultDeps(), ...overrides };
  let state: VoiceCaptureState = { phase: "idle" };
  let stream: VoiceStreamLike | null = null;
  let recorder: VoiceRecorderLike | null = null;
  let startedAt = 0;
  /** Goes up on every cancel, so a permission that arrives late finds its request is gone. */
  let cancellations = 0;
  let stopTicker: (() => void) | null = null;
  let meter: VoiceLevelMeter | null = null;
  let levels: number[] = [];
  let releaseWakeLock: (() => void) | null = null;
  let kept: VoiceRecording | null = null;
  let abort: AbortController | null = null;

  function setState(next: VoiceCaptureState): void {
    state = next;
    options.onState(next);
  }

  function stopTracks(): void {
    for (const track of stream?.getTracks() ?? []) track.stop();
    stream = null;
  }

  function endRecordingMachinery(): void {
    stopTicker?.();
    stopTicker = null;
    meter?.close();
    meter = null;
    levels = [];
    releaseWakeLock?.();
    releaseWakeLock = null;
  }

  async function startRecording(): Promise<void> {
    if (state.phase !== "idle") return;
    const askedAt = cancellations;
    const unwanted = (): boolean => askedAt !== cancellations || state.phase !== "idle";
    let opened: VoiceStreamLike;
    try {
      opened = await deps.getStream();
    } catch (error) {
      if (!unwanted()) {
        const denied = error instanceof DOMException && error.name === "NotAllowedError";
        setState({ phase: "idle", startError: denied ? "denied" : "unavailable" });
      }
      return;
    }
    if (unwanted()) {
      for (const track of opened.getTracks()) track.stop();
      return;
    }
    stream = opened;
    const chunks: Blob[] = [];
    try {
      const made = deps.makeRecorder(opened);
      recorder = made;
      made.ondataavailable = (event) => {
        if (event.data) chunks.push(event.data);
      };
      // A cancelled recorder can end after the next recording has started.
      const ended = (): void => { if (recorder === made) onRecorderStopped(chunks); };
      made.onstop = ended;
      made.onerror = () => {
        if (recorder !== made) return;
        if (state.phase === "recording") finishRecording();
        stopTracks();
        setTimeout(ended, RECORDER_ERROR_WAIT_MS);
      };
      made.start();
    } catch {
      stopTracks();
      recorder = null;
      setState({ phase: "idle", startError: "unavailable" });
      return;
    }
    startedAt = deps.now();
    meter = deps.openMeter(opened);
    levels = [];
    setState(meter === null
      ? { phase: "recording", elapsedMs: 0 }
      : { phase: "recording", elapsedMs: 0, levels: [] });
    releaseWakeLock = deps.acquireWakeLock();
    stopTicker = deps.startTicker(() => {
      if (state.phase !== "recording") return;
      const elapsedMs = deps.now() - startedAt;
      if (meter === null) {
        setState({ phase: "recording", elapsedMs });
        return;
      }
      levels = [...levels, meter.read()].slice(-VOICE_LEVEL_HISTORY);
      setState({ phase: "recording", elapsedMs, levels });
    });
  }

  function finishRecording(): void {
    const keptMs = deps.now() - startedAt;
    endRecordingMachinery();
    setState({ phase: "transcribing", keptMs });
  }

  function stopRecording(): void {
    if (state.phase !== "recording" || recorder === null) return;
    finishRecording();
    const stopping = recorder;
    stopping.stop();
    // A recorder that never says that it stopped must not keep the microphone.
    setTimeout(() => stopping.onstop?.(), RECORDER_STOP_WAIT_MS);
  }

  function onRecorderStopped(taken: Blob[]): void {
    // The recorder also ends by itself, for example when a headset disconnects.
    if (state.phase === "recording") finishRecording();
    stopTracks();
    recorder = null;
    if (state.phase !== "transcribing") return;
    const mediaType = taken[0]?.type || "audio/webm";
    kept = {
      blob: new Blob(taken, { type: mediaType }),
      mediaType,
      keptMs: state.keptMs
    };
    options.onRecorded?.(kept);
    void transcribeKept();
  }

  async function transcribeKept(): Promise<void> {
    const holding = kept;
    if (holding === null) {
      kept = null;
      setState({ phase: "idle" });
      return;
    }
    if (state.phase !== "transcribing") {
      setState({ phase: "transcribing", keptMs: holding.keptMs });
    }
    const controller = new AbortController();
    abort = controller;
    try {
      const body = {
        audio: await blobToBase64(holding.blob),
        media_type: holding.mediaType
      };
      const answer = await deps.transcribe(body, controller.signal);
      if (controller.signal.aborted) return;
      abort = null;
      kept = null;
      setState({ phase: "idle" });
      options.onTranscript(answer.transcript.trim());
    } catch (error) {
      if (controller.signal.aborted) return;
      abort = null;
      setState({
        phase: "failed",
        keptMs: holding.keptMs,
        reason: errorMessage(error),
        canRetry: !(error instanceof VoiceTranscriptionError) || error.canRetry
      });
    }
  }

  /** Let the recorder go before it stops, so its end signal finds that it is not wanted. */
  function dropRecorder(): void {
    const dropped = recorder;
    recorder = null;
    if (state.phase === "recording") dropped?.stop();
    stopTracks();
  }

  function cancel(): void {
    cancellations += 1;
    if (state.phase === "recording") {
      endRecordingMachinery();
      dropRecorder();
      setState({ phase: "idle" });
      return;
    }
    if (state.phase === "transcribing") {
      abort?.abort();
      abort = null;
      dropRecorder(); // A recorder can still hand over its sound after Cancel.
      kept = null;
      setState({ phase: "idle" });
      return;
    }
    if (state.phase === "failed") {
      kept = null;
      setState({ phase: "idle" });
    }
  }

  function retry(): void {
    if (state.phase !== "failed" || !state.canRetry || kept === null) return;
    setState({ phase: "transcribing", keptMs: kept.keptMs });
    void transcribeKept();
  }

  return {
    state: () => state,
    startRecording,
    stopRecording,
    cancel,
    retry,
    leave: () => {
      if (state.phase === "recording") stopRecording();
      else if (state.phase === "idle") {
        cancellations += 1;
        setState({ phase: "idle" });
      }
    },
    restore: (recording, reason) => {
      if (state.phase !== "idle") return;
      kept = recording;
      setState({ phase: "failed", keptMs: recording.keptMs, reason, canRetry: true });
    }
  };
}

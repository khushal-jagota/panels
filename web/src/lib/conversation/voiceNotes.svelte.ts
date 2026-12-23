/** The one owner of voice notes. A recording belongs to a draft, not to the message box that
 *  started it, so it survives when the box goes away. */
import { untrack } from "svelte";
import { inDesktopApp } from "../savedSession";
import { textDraft } from "./composerDraft";
import { forgetVoiceRecording, recallVoiceRecording, saveVoiceRecording } from "../outbox/draftPieces";
import {
  createVoiceCapture,
  joinSpokenWords,
  voiceCaptureSupported,
  type VoiceCapture,
  type VoiceCaptureDeps,
  type VoiceCaptureState,
  type VoiceRecording
} from "./voiceCapture";

/** A page can close its box before the next page opens one for the same draft. */
export const VOICE_LEAVE_WAIT_MS = 2_000;
/** The saved sound is read in milliseconds. Only in a duplicated tab does the read wait for longer. */
const RECALL_WAIT_MS = 500;

/** A box that shows a draft. One with its own rules for the text gives its own `text`. */
type VoiceBox = { draft?: { text: string } };

class VoiceNote {
  state = $state.raw<VoiceCaptureState>({ phase: "idle" });
  readonly capture: VoiceCapture;
  readonly #key: string;
  readonly #boxes = new Set<VoiceBox>();
  #leaving: ReturnType<typeof setTimeout> | undefined;
  /** Set from the start of a recording. It answers with the sound that could not be saved, or null. */
  #unsaved: { promise: Promise<VoiceRecording | null>; resolve: (recording: VoiceRecording | null) => void } | null = null;
  /** This tab saved or found the sound, so this tab may remove it. */
  #owns = false;
  #storage: Promise<unknown> = Promise.resolve();
  readonly #recalled: Promise<unknown>;
  /** Not in the Mac app: there the window stays open, and nothing tells the person why. Each note
   *  has its own, because the browser keeps one copy of a shared one. */
  readonly #askBeforeUnload = (event: BeforeUnloadEvent): void => event.preventDefault();

  constructor(key: string, overrides: Partial<VoiceCaptureDeps>) {
    this.#key = key;
    this.capture = createVoiceCapture({
      onState: state => this.#follow(state),
      onRecorded: recording => {
        const unsaved = this.#unsaved;
        this.#owns = true;
        this.#store(async () => unsaved?.resolve(await saveVoiceRecording(key, recording) ? null : recording));
      },
      onTranscript: words => this.#land(words)
    }, overrides);
    const recall = recallVoiceRecording(key).then(recording => {
      if (!recording || this.state.phase !== "idle") return;
      this.#owns = true;
      this.capture.restore(recording, "The page was reloaded before the words arrived.");
    });
    this.#recalled = Promise.race([recall, new Promise(resolve => setTimeout(resolve, RECALL_WAIT_MS))]);
  }

  #store(act: () => Promise<unknown>): void {
    this.#storage = this.#storage.then(act).catch(() => undefined);
  }

  #follow(state: VoiceCaptureState): void {
    const before = this.state.phase;
    this.state = state;
    if (state.phase === before) return;
    if (state.phase === "recording") {
      let resolve!: (recording: VoiceRecording | null) => void;
      const promise = new Promise<VoiceRecording | null>(settle => { resolve = settle; });
      this.#unsaved = { promise, resolve };
      if (!inDesktopApp()) window.addEventListener("beforeunload", this.#askBeforeUnload);
    }
    if (before === "recording") window.removeEventListener("beforeunload", this.#askBeforeUnload);
    if (state.phase === "idle") {
      this.#unsaved?.resolve(null);
      this.#unsaved = null;
      if (this.#owns) this.#store(() => forgetVoiceRecording(this.#key));
      this.#owns = false;
    }
  }

  #land(words: string): void {
    if (words === "") return;
    const draft = [...this.#boxes].findLast(box => box.draft)?.draft ?? textDraft(this.#key);
    draft.text = joinSpokenWords(draft.text, words);
  }

  show(box: VoiceBox): () => void {
    clearTimeout(this.#leaving);
    this.#boxes.add(box);
    return () => {
      this.#boxes.delete(box);
      if (this.#boxes.size === 0) this.#leaving = setTimeout(() => this.capture.leave(), VOICE_LEAVE_WAIT_MS);
    };
  }

  /** A new recording must not replace one that a reload left behind. */
  async start(): Promise<void> {
    await this.#recalled;
    await this.capture.startRecording();
  }

  async keepForReload(): Promise<void> {
    this.capture.leave();
    const recording = await this.#unsaved?.promise;
    // The browser can close its store at any time, and the next use opens it again.
    if (recording && !await saveVoiceRecording(this.#key, recording)) throw new Error("The voice recording could not be saved.");
  }
}

const notes = new Map<string, VoiceNote>();

export function voiceNoteFor(key: string, overrides: Partial<VoiceCaptureDeps> = {}): VoiceNote {
  let note = notes.get(key);
  if (!note) notes.set(key, note = new VoiceNote(key, overrides));
  return note;
}

/** Panels is about to reload the page: end each recording, and wait until its sound is saved. */
export async function keepVoiceNotesForReload(): Promise<void> {
  await Promise.all([...notes.values()].map(note => note.keepForReload()));
}

/** Connect a message box to the voice note of its draft, for as long as the box is on screen. */
export function voiceNoteInBox(key: () => string | null, draft?: { text: string }) {
  const note = $derived.by(() => { const now = key(); return now === null ? null : voiceNoteFor(now); });
  $effect(() => {
    const shown = note;
    return shown ? untrack(() => shown.show({ draft })) : undefined;
  });
  const available = voiceCaptureSupported();
  return {
    get state(): VoiceCaptureState { return note?.state ?? { phase: "idle" }; },
    available,
    start: () => void note?.start(),
    cancel: () => note?.capture.cancel(),
    stop: () => note?.capture.stopRecording(),
    retry: () => note?.capture.retry()
  };
}

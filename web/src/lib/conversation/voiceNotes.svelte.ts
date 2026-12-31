/** The one owner of voice notes. A recording belongs to a draft, not to the message box that
 *  started it, so it survives when the box goes away. */
import { untrack } from "svelte";
import { SvelteMap } from "svelte/reactivity";
import { inDesktopApp } from "../savedSession";
import { textDraft } from "./composerDraft";
import { lateDraftKey } from "../outbox/drafts";
import { forgetVoiceRecording, lateVoiceKeys, recallVoiceRecording, saveVoiceRecording } from "../outbox/draftPieces";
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
type VoiceBox = { draft?: { text: string; recorded?: (words: string, recording: VoiceRecording) => void } };

class VoiceNote {
  state = $state.raw<VoiceCaptureState>({ phase: "idle" });
  readonly capture: VoiceCapture;
  readonly #key: string;
  /** The draft that gets the words. The saved sound stays under the key of this note. */
  #wordsTo: string;
  readonly #boxes = new Set<VoiceBox>();
  #leaving: ReturnType<typeof setTimeout> | undefined;
  /** Set from the start of a recording. It answers with the sound that could not be saved, or null. */
  #unsaved: { promise: Promise<VoiceRecording | null>; resolve: (recording: VoiceRecording | null) => void } | null = null;
  /** The draft whose sound this tab saved or found, so this tab may remove it. */
  #owned: string | null = null;
  /** The drafts whose recordings a reload can have left behind. This box shows them one at a time. */
  readonly #left = new Set<string>();
  readonly #toRecall: string[] = [];
  #recalledOne = false;
  #recalling: Promise<unknown> = Promise.resolve();
  #storage: Promise<unknown> = Promise.resolve();
  #recalled: Promise<unknown> = Promise.resolve();
  /** Not in the Mac app: there the window stays open, and nothing tells the person why. Each note
   *  has its own, because the browser keeps one copy of a shared one. */
  readonly #askBeforeUnload = (event: BeforeUnloadEvent): void => event.preventDefault();

  constructor(key: string, overrides: Partial<VoiceCaptureDeps>) {
    this.#key = this.#wordsTo = key;
    this.capture = createVoiceCapture({
      onState: state => this.#follow(state),
      onRecorded: recording => {
        const unsaved = this.#unsaved;
        this.#owned = key;
        this.#store(async () => unsaved?.resolve(await saveVoiceRecording(key, recording) ? null : recording));
      },
      onTranscript: (words, recording) => this.#land(words, recording)
    }, overrides);
    this.recall([key]);
  }

  /** Show what a reload left under these drafts, each after the one before it is done. */
  recall(keys: readonly string[]): void {
    for (const key of keys) if (!this.#left.has(key)) {
      this.#left.add(key);
      this.#toRecall.push(key);
    }
    this.#recalling = this.#recalling.then(() => this.#recallNext()).catch(() => undefined);
    this.#recalled = Promise.race([this.#recalling, new Promise(resolve => setTimeout(resolve, RECALL_WAIT_MS))]);
  }

  async #recallNext(): Promise<void> {
    await this.#storage;
    while (this.state.phase === "idle" && this.#toRecall.length) {
      const key = this.#toRecall[0];
      const recording = await recallVoiceRecording(key);
      // A recording can start while this one is read. This one then waits for its end.
      if (recording && this.state.phase !== "idle") return;
      this.#toRecall.shift();
      if (!recording) continue;
      this.#owned = key;
      this.capture.restore(recording, this.#recalledOne ? "This is another recording from before the reload."
        : "The page was reloaded before the words arrived.");
      this.#recalledOne = true;
    }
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
      const owned = this.#owned;
      if (owned !== null) this.#store(() => forgetVoiceRecording(owned));
      this.#owned = null;
      this.recall([]);
    }
  }

  #land(words: string, recording: VoiceRecording): void {
    const box = [...this.#boxes].findLast(box => box.draft);
    box?.draft?.recorded?.(words, recording);
    const draft = box?.draft ?? textDraft(this.#wordsTo);
    draft.text = joinSpokenWords(draft.text, words);
  }

  get active(): boolean { return this.state.phase !== "idle"; }

  /** Its box is gone, and the box of `key` takes over. False while a box still shows it. */
  moveTo(key: string): boolean {
    if (this.#boxes.size || !this.active) return false;
    this.#wordsTo = key;
    return true;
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
  async transcribeFile(file: File): Promise<void> {
    await this.#recalled;
    if (this.state.phase !== "idle") return;
    const recording = { blob: file, mediaType: file.type === "audio/x-m4a" ? "audio/mp4" : file.type, keptMs: 0 };
    this.#owned = this.#key;
    this.#store(() => saveVoiceRecording(this.#key, recording));
    this.capture.restore(recording, "Ready to transcribe.");
    this.capture.retry();
  }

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
/** Notes of late boxes that joined the box of this draft while they still recorded or waited for words. */
const joined = new SvelteMap<string, readonly VoiceNote[]>();

export function voiceNoteFor(key: string, overrides: Partial<VoiceCaptureDeps> = {}): VoiceNote {
  let note = notes.get(key);
  if (!note) notes.set(key, note = new VoiceNote(key, overrides));
  return note;
}

/** What a box shows: the recording that runs, or else the first note that is not done. */
export function noteInBox(key: string): VoiceNote {
  const own = voiceNoteFor(key);
  const all = [own, ...joined.get(key) ?? []];
  return all.find(note => note.state.phase === "recording") ?? all.find(note => note.active) ?? own;
}

/** The recordings of late boxes that are gone go on in the owner's own box, also after a reload.
 *  `kept` names the boxes on screen. */
export async function gatherLateVoiceNotes(key: string, kept: readonly string[]): Promise<void> {
  const saved = await lateVoiceKeys(key);
  const before = joined.get(key) ?? [];
  const moved = [...notes].flatMap(([late, note]) => late.startsWith(lateDraftKey(key, "")) && !kept.includes(late)
    && !before.includes(note) && note.moveTo(key) ? [note] : []);
  if (moved.length) joined.set(key, [...before.filter(note => note.active), ...moved]);
  const left = saved.filter(late => !kept.includes(late) && !notes.has(late));
  if (left.length) voiceNoteFor(key).recall(left);
}

/** Regular Staff is about to reload the page: end each recording, and wait until its sound is saved. */
export async function keepVoiceNotesForReload(): Promise<void> {
  await Promise.all([...notes.values()].map(note => note.keepForReload()));
}

/** Connect a message box to the voice note of its draft, for as long as the box is on screen. */
export function voiceNoteInBox(key: () => string | null, draft?: VoiceBox["draft"]) {
  const note = $derived.by(() => { const now = key(); return now === null ? null : noteInBox(now); });
  $effect(() => {
    const shown = note;
    return shown ? untrack(() => shown.show({ draft })) : undefined;
  });
  const available = voiceCaptureSupported();
  return {
    get state(): VoiceCaptureState { return note?.state ?? { phase: "idle" }; },
    available,
    start: () => void note?.start(),
    transcribeFile: (file: File) => void note?.transcribeFile(file),
    cancel: () => note?.capture.cancel(),
    stop: () => note?.capture.stopRecording(),
    retry: () => note?.capture.retry()
  };
}

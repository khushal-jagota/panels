import { keepField } from "../updates/restartHandoff";
import { randomClientId } from "../clientIdentity";
import type { VoiceRecording } from "../conversation/voiceCapture";
import type { SentMessagePiece } from "../conversation/wire";
import { sentMessagePieceFrom } from "../conversation/sentMessages/codec";
import { lateDraftKey } from "./drafts";
import { nameOf, read, put, messagesReady } from "./storage";

const DRAFT_PREFIX = "panels.outbox.";
type Pointer = { storage: "indexed_db"; store_key: string; reservations: [] };

function readSession(key: string): string | null {
  try { return window.sessionStorage.getItem(key); } catch { return null; }
}
function pointerFrom(stored: string | null): Pointer | null {
  if (stored === null) return null;
  try {
    const value = JSON.parse(stored) as Partial<Pointer>;
    if (value?.storage !== "indexed_db" || typeof value.store_key !== "string") return null;
    return value as Pointer;
  } catch { return null; }
}


export async function saveDraftPieces(key: string, pieces: readonly SentMessagePiece[]): Promise<boolean> {
  try {
    await messagesReady();
    await put(nameOf("pieces", key), pieces.length ? pieces : undefined);
    return true;
  } catch { return false; }
}

export async function readDraftPieces(key: string): Promise<SentMessagePiece[]> {
  try {
    await messagesReady();
    const content = await read<unknown[]>(nameOf("pieces", key));
    return content?.flatMap(piece => sentMessagePieceFrom(piece) ?? []) ?? [];
  } catch { throw new Error("The files saved in this browser could not be read. Try again."); }
}

// --- Voice recordings that wait for their words ----------------------------------------------

const voiceKey = (draftKey: string) => `${DRAFT_PREFIX}voice:${draftKey}`;

/** Only one tab shows a recording. A duplicated tab copies the pointer, and it waits here until
 *  the tab that recorded has gone. */
function holdInThisTab(storeKey: string): Promise<void> {
  if (typeof navigator === "undefined" || !navigator.locks) return Promise.resolve();
  return new Promise(held => {
    void navigator.locks.request(storeKey, () => { held(); return new Promise<never>(() => {}); }).catch(() => held());
  });
}

/** Keep a draft's recording for this tab. The answer says whether it held. */
export async function saveVoiceRecording(draftKey: string, recording: VoiceRecording): Promise<boolean> {
  const storeKey = `voice:${draftKey}:${randomClientId()}`;
  try {
    void holdInThisTab(storeKey);
    await messagesReady();
    await put(nameOf("voice", storeKey), recording);
    const pointer: Pointer = { storage: "indexed_db", store_key: storeKey, reservations: [] };
    keepField(voiceKey(draftKey), JSON.stringify(pointer));
    return true;
  } catch {
    await put(nameOf("voice", storeKey), undefined).catch(() => undefined);
    return false;
  }
}

export async function forgetVoiceRecording(draftKey: string): Promise<void> {
  const pointer = pointerFrom(readSession(voiceKey(draftKey)));
  if (!pointer) return;
  window.sessionStorage.removeItem(voiceKey(draftKey));
  await put(nameOf("voice", pointer.store_key), undefined).catch(() => undefined);
}

/** The late boxes of this draft with a saved recording, oldest first. */
export async function lateVoiceKeys(draftKey: string): Promise<string[]> {
  await messagesReady();
  const late = voiceKey(lateDraftKey(draftKey, ""));
  return Array.from({ length: sessionStorage.length }, (_, index) => sessionStorage.key(index)!)
    .filter(key => key.startsWith(late))
    .sort((a, b) => Number(a.slice(late.length)) - Number(b.slice(late.length)))
    .map(key => key.slice(voiceKey("").length));
}

/** The recording that a reload of this tab left behind. */
export async function recallVoiceRecording(draftKey: string): Promise<VoiceRecording | null> {
  const pointer = pointerFrom(readSession(voiceKey(draftKey)));
  if (!pointer) return null;
  await holdInThisTab(pointer.store_key);
  await messagesReady();
  return await read(nameOf("voice", pointer.store_key)).catch(() => null) as VoiceRecording | undefined ?? null;
}

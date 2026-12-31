import { pageMeta } from "../pageMeta";
import { bothNames } from "../../../../server/shared/renamedHeaders";
import { PRIVATE_PLACES } from '../privatePlaces';
import { get, writable } from 'svelte/store';
import { clientIdentityHeaders, isSignInWrite, randomClientId } from '../clientIdentity';
import { signalWithLimit } from '../requestLimit/limit';
import { REQUEST_LIMIT_MS } from '../requestLimit/config';
import { noteUpdateRefusal, updateRefusal } from './writePause';
import { refreshScreen } from '../resourceVersions/refresh';
import { stageMessages, moveStagedMessages } from '../outbox/move';
import { messagesReady, startMessageStorage, waitingForMessageHome } from '../outbox/storage';
import { flushDrafts, pendingDrafts } from '../outbox/drafts';
import { databasesBack } from '../savedEntries';
import { keepField, discardRestartCopy, indexedRestartCopies, keepForRestart, restoreAfterRestart } from './restartHandoff';

export interface RecoveredDraft { id: string; label: string; value: string }
export const recoveredDrafts = writable<RecoveredDraft[]>([]);
interface SavedField extends RecoveredDraft { route: string; selector: string; checked?: boolean }
interface SavedWrite {
  id: string; input: string; method: string; headers: [string, string][];
  order: number; body: BodyInit | null; form?: [string, FormDataEntryValue][];
}
function serverScope(): string {
  return pageMeta('server-address')?.content || location.origin;
}
function fieldsKey(): string { return 'panels.update-fields:' + serverScope(); }
function recoveryKey(): string { return 'panels.update-recovery:' + serverScope(); }
const SESSION_KEY = 'panels.update-session';
const live = new Set<string>();
let writes = Promise.resolve();
let recovering: Promise<void> | null = null;
let capture: (() => void) | null = null;
let session: string | null = null;
let nextOrder = Date.now();
export const replacingScreens = writable(false);
export function isUpdateScreenReplacement(): boolean { return get(replacingScreens); }
let preparation = 0;
export function cancelUpdateScreenReplacement(): void {
  preparation++;
  replacingScreens.set(false);
  if (typeof indexedDB !== 'undefined')
    void discardRestartCopy(sessionStorage, indexedRestartCopies, serverScope()).catch(() => undefined);
}
function sessionId(): string {
  if (session) return session;
  session = sessionStorage.getItem(SESSION_KEY + ':' + serverScope()) || randomClientId();
  keepField(SESSION_KEY + ':' + serverScope(), session);
  return session;
}
async function database(): Promise<IDBDatabase> {
  await databasesBack();
  return new Promise((resolve, reject) => {
    const request = indexedDB.open('panels-update-handoff', 1);
    request.onupgradeneeded = () => request.result.createObjectStore('writes', { keyPath: 'id' });
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}
async function stored<T>(mode: IDBTransactionMode, action: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const db = await database();
  try {
    return await new Promise<T>((resolve, reject) => {
      const transaction = db.transaction('writes', mode);
      const request = action(transaction.objectStore('writes'));
      transaction.oncomplete = () => resolve(request.result);
      transaction.onerror = () => reject(transaction.error);
      transaction.onabort = () => reject(transaction.error);
    });
  } finally { db.close(); }
}
/** Call only for a request that did not leave the page or a proven pre-admission refusal. */
export async function retainRefusedWrite(input: string, init: RequestInit): Promise<string> {
  const id = `${sessionId()}:${randomClientId()}`;
  const entry: SavedWrite = {
    id, input, order: ++nextOrder, method: init.method ?? 'GET', headers: [...new Headers(init.headers).entries()],
    body: init.body instanceof FormData ? null : init.body ?? null,
    ...(init.body instanceof FormData ? { form: [...init.body.entries()] } : {})
  };
  live.add(id);
  const save = stored('readwrite', store => store.put(entry)).then(() => {});
  writes = writes.then(() => save);
  try { await save; } catch (error) { live.delete(id); throw error; }
  return id;
}
/** Remove before dispatch: a lost reply must never leave an automatically replayable request. */
export async function settleRefusedWrite(id: string): Promise<void> {
  await stored('readwrite', store => store.delete(id));
  live.delete(id);
}
function addRecovery(value: RecoveredDraft): void {
  recoveredDrafts.update(values => {
    const next = [...values.filter(item => item.id !== value.id), value];
    keepField(recoveryKey(), JSON.stringify(next));
    return next;
  });
}
export function dismissRecoveredDraft(id: string): void {
  const fields = readFields().filter(field => field.id !== id);
  keepField(fieldsKey(), JSON.stringify(fields));
  recoveredDrafts.update(values => {
    const next = values.filter(value => value.id !== id);
    keepField(recoveryKey(), JSON.stringify(next));
    return next;
  });
}
/** The field of a saved entry on the open page. The place in the page can shift with an update, so the label counts first. */
function fieldOf({ route, selector, label }: SavedField): HTMLElement | null {
  if (route !== location.hash) return null;
  const fields = [...document.querySelectorAll<HTMLElement>('input, textarea, select, [contenteditable]')]
    .filter(field => !field.closest('[data-update-recovered-drafts]'));
  const place = fields.find(field => locator(field) === selector);
  const named = fields.filter(field => labelOf(field) === label);
  if (place && (named.includes(place) || !named.length)) return place;
  return named.length === 1 ? named[0]! : null;
}
/** An entry goes by itself only when its field holds exactly the same words. An earlier version saved it for these screens too. */
export function dropReturnedDrafts(): void {
  for (const draft of get(recoveredDrafts)) {
    if (!isField(draft)) continue;
    const field = fieldOf(draft);
    if (field && valueOf(field).value === draft.value) dismissRecoveredDraft(draft.id);
  }
}
export const isField = (draft: RecoveredDraft): draft is SavedField => 'selector' in draft && 'route' in draft;
export function recoverUpdateWrites(appSha: string): Promise<void> {
  if (isUpdateScreenReplacement()) return Promise.resolve();
  if (recovering) return recovering;
  recovering = (async () => {
    await messagesReady();
    const entries = await stored('readonly', store => store.getAll()) as SavedWrite[];
    const own = entries.filter(entry => entry.id.startsWith(sessionId() + ':') && !live.has(entry.id));
    // Screens from before this rule could keep one. It goes, and is never sent.
    for (const entry of own) if (isSignInWrite(entry.method, entry.input)) await settleRefusedWrite(entry.id);
    const pending = own.filter(entry => !isSignInWrite(entry.method, entry.input));
    const { restoreFiles, UPLOAD_ROOTS } = await import('../outbox/files');
    // Already saved by the message outbox. The update replay must never become a second sender.
    const owned = (entry: SavedWrite) => /\/conversation\/send$|\/held-prompts\/[^?]+\?for=edit/.test(entry.input);
    for (const entry of pending.filter(owned)) await settleRefusedWrite(entry.id);
    const uploads = pending.filter(entry => UPLOAD_ROOTS.some(root => entry.input.startsWith(root)));
    // The upload owner needs response IDs and the original File. It owns continuation.
    for (const entry of uploads) await settleRefusedWrite(entry.id);
    await restoreFiles(uploads);
    for (const entry of pending.filter(entry => !uploads.includes(entry) && !owned(entry)).sort((a, b) => a.order - b.order)) {
      if (!entry.id.startsWith(sessionId() + ':') || live.has(entry.id)) continue;
      await settleRefusedWrite(entry.id);
      const headers = new Headers(entry.headers);
      for (const [name, value] of Object.entries(bothNames({ 'X-Regular-Staff-App-SHA': appSha }))) headers.set(name, value);
      const body = entry.form ? new FormData() : entry.body;
      if (entry.form && body instanceof FormData) for (const [key, value] of entry.form) body.append(key, value);
      if (entry.form) headers.delete('content-type');
      try {
        const response = await fetch(entry.input, { method: entry.method, body,
          headers: clientIdentityHeaders(headers), signal: signalWithLimit(REQUEST_LIMIT_MS) });
        if (response.ok) {
          window.dispatchEvent(new Event('panels:update-write-recovered'));
          void refreshScreen().catch(() => undefined);
          continue;
        }
        // A second explicit pre-handler refusal is still safe to retain for the next status read.
        const refusal = await updateRefusal(response);
        if (refusal) {
          await stored('readwrite', store => store.put(entry));
          noteUpdateRefusal(refusal);
          break;
        }
        addRecovery({ id: entry.id, label: 'Review the action', value: 'Regular Staff could not finish this action. Check the result before another attempt.\n' + describe(entry) });
      } catch {
        addRecovery({ id: entry.id, label: 'Check the action', value: 'The server did not answer. Check the result before another attempt.\n' + describe(entry) });
      }
    }
  })().finally(() => { recovering = null; });
  return recovering;
}
function describe(entry: SavedWrite): string {
  return entry.form ? entry.form.map(([name, value]) => `${name}: ${typeof value === 'string' ? value : value.name}`).join('\n')
    : typeof entry.body === 'string' ? entry.body : entry.input;
}
function readFields(): SavedField[] {
  try { return JSON.parse(sessionStorage.getItem(fieldsKey()) ?? '[]') as SavedField[]; } catch { return []; }
}
function locator(element: HTMLElement): string {
  if (element.id) return '#' + CSS.escape(element.id);
  const segments: string[] = [];
  let current: HTMLElement | null = element;
  while (current && current.id !== 'app' && current !== document.body) {
    const parent: HTMLElement | null = current.parentElement;
    if (!parent) break;
    segments.unshift(`${current.tagName.toLowerCase()}:nth-child(${[...parent.children].indexOf(current) + 1})`);
    current = parent;
  }
  return `${current?.id === 'app' ? '#app' : 'body'} > ${segments.join(' > ')}`;
}
const labelOf = (element: HTMLElement): string =>
  element.getAttribute('aria-label') || element.getAttribute('placeholder') || 'Recent edit';
function valueOf(element: HTMLElement): { empty: boolean; value: string } {
  const value = 'value' in element ? String(element.value) : element.innerText;
  const box = element instanceof HTMLInputElement && ['checkbox', 'radio'].includes(element.type);
  return { empty: !value, value: box ? `${element.checked ? 'Selected' : 'Not selected'}: ${value}` : value };
}
/** Never synthesize input or change events: some fields save on change. */
export function startUpdateHandoff(): () => void {
  const edits = new Map<HTMLElement, { id: string; route: string; selector: string; label: string }>();
  const retained = readFields();
  try { for (const value of JSON.parse(sessionStorage.getItem(recoveryKey()) ?? '[]') as RecoveredDraft[]) addRecovery(value); } catch {}
  for (const field of retained) addRecovery(field);
  const snapshot = (): void => {
    const fields = new Map(readFields().map(field => [field.id, field]));
    for (const [element, identity] of edits) {
      if (!element.isConnected) continue;
      const { empty, value } = valueOf(element);
      if (!empty) fields.set(identity.id, { ...identity, value });
    }
    keepField(fieldsKey(), JSON.stringify([...fields.values()]));
  };
  const save = (event: Event): void => {
    const element = event.target;
    if (!(element instanceof HTMLElement) || element.closest('[data-update-recovered-drafts], [data-composer-draft], ' + PRIVATE_PLACES)) return;
    if (!(element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement || element instanceof HTMLSelectElement || element.isContentEditable)) return;
    if (element instanceof HTMLInputElement && ['password', 'file', 'hidden'].includes(element.type)) return;
    const selector = locator(element);
    edits.set(element, { id: `${location.hash}:${selector}`, route: location.hash, selector, label: labelOf(element) });
  };
  document.addEventListener('input', save, true);
  document.addEventListener('change', save, true);
  capture = snapshot;
  // The Mac app of an earlier version calls the old names.
  window.__regularStaffCancelScreenReplacement = window.__panelsCancelScreenReplacement = cancelUpdateScreenReplacement;
  window.__regularStaffPrepareScreenReplacement = window.__panelsPrepareScreenReplacement = async (options?: { restart?: boolean }) => {
    try { await prepareUpdateScreenReplacement(options?.restart === true); return true; } catch { return false; }
  };
  return () => { document.removeEventListener('input', save, true); document.removeEventListener('change', save, true); capture = null; for (const owner of ["regularStaff", "panels"] as const) { delete window[`__${owner}PrepareScreenReplacement`]; delete window[`__${owner}CancelScreenReplacement`]; } };
}
/** The Mac app restarts next, and session storage does not survive that. */
export async function prepareUpdateScreenReplacement(restart = false): Promise<void> {
  const attempt = ++preparation;
  replacingScreens.set(true);
  noteUpdateRefusal('screens_outdated');
  try {
    capture?.();
    const { keepVoiceNotesForReload } = await import('../conversation/voiceNotes.svelte');
    await keepVoiceNotesForReload();
    const { flushFiles, pendingFiles } = await import('../outbox/files');
    const files = waitingForMessageHome() ? pendingFiles() : undefined;
    // A reload keeps the tab's drafts, but only a restart copy can carry file bytes.
    const pending = restart && files ? { entries: pendingDrafts(), files } : undefined;
    if (!files || (!restart && files.length)) {
      await messagesReady();
      await flushFiles();
      await flushDrafts();
    }
    await writes;
    if (attempt !== preparation) throw new Error('Update canceled');
    if (restart) await keepForRestart(sessionStorage, indexedRestartCopies, serverScope(), Date.now(), pending);
  } catch (error) {
    if (attempt === preparation) cancelUpdateScreenReplacement();
    throw error;
  }
}

/** The screen mounts immediately. Sending waits for this home's saved work. */
export function restoreUpdateHandoff(): void {
  const scope = serverScope();
  const stage = () => stageMessages(scope, sessionStorage, localStorage);
  try { stage(); } catch { /* Retry before the first send. */ }
  startMessageStorage(async () => {
    stage();
    const { importPendingFiles, restoreFiles } = await import('../outbox/files');
    await restoreAfterRestart(sessionStorage, indexedRestartCopies, scope, Date.now(), async files => {
      await importPendingFiles(files);
      stage();
    });
    await moveStagedMessages(scope, localStorage);
    await restoreFiles([]);
    for (const field of readFields()) addRecovery(field);
    for (const value of JSON.parse(sessionStorage.getItem(recoveryKey()) ?? '[]') as RecoveredDraft[]) addRecovery(value);
  });
}
type ScreenReplacement<Owner extends string> = { [Name in `__${Owner}CancelScreenReplacement`]?: () => void } & { [Name in `__${Owner}PrepareScreenReplacement`]?: (options?: { restart?: boolean }) => Promise<boolean> };
declare global { interface Window extends ScreenReplacement<"regularStaff" | "panels"> {} }

// A small log of why this app lost its connection, sent to the server in the background.
//
// The page records what it saw. This side records what only the native side can see: the
// Mac's sleep, wake and screen lock. Events wait in a file in the app's data folder, so a quit or a crash
// does not lose them. The server takes the batch at `POST /api/client-events`.
import { app, netLog, powerMonitor } from 'electron';
import { mkdirSync, readdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { readJson, removeJson, writeJson } from './stored_json';
import { serverAddress } from './server_address';
import { desktopIdentity, desktopIdentityHeaders } from './client_identity';
import { createHash } from 'node:crypto';
import { FailureQueue } from './failures/queue';
import { setReporter, startWorkspace, workspace } from './failures/report';

const EVENTS_FILE = 'connection-events.json';
const MAX_EVENTS = 200;
const MAX_BATCH = 50;
const SEND_DELAY_MS = 5_000;
const RETRY_MS = 30_000;
/** After a 429 the server asks for a minute. */
const TOO_MANY_BATCHES_MS = 60_000;
const SEND_LIMIT_MS = 10_000;

// The event shape is version 1 of `POST /api/client-events`, owned by the server's design for
// the stream-close record. The server names the client by the identity header.
type NativeEvent = {
  /** Epoch milliseconds. */
  at: number;
  kind: 'power';
  power?: 'suspend' | 'resume' | 'lock' | 'unlock';
};

let failures: FailureQueue | undefined;
let nextBatchAt = 0;

/** Each log belongs to one server and one installation. Delete every one but the selected one. */
function forgetOtherFailureLogs(selected: string | null): void {
  const folder = app.getPath('userData');
  for (const name of readdirSync(folder))
    if (name.startsWith('failures-') && !(selected && name.startsWith(selected))) rmSync(join(folder, name), { force: true });
}

// Share the device budget with power events, but never mix the two payloads.
// A server that cannot read a failure must still receive every power event.
export function selectFailureLog(): void {
  failures?.stop();
  setReporter(() => {});
  startWorkspace(false);
  const address = serverAddress();
  try {
    if (!address) return forgetOtherFailureLogs(null);
    const id = desktopIdentity().device_id;
    const key = createHash('sha256').update(JSON.stringify([address, id])).digest('hex');
    const name = 'failures-' + key + '.json';
    forgetOtherFailureLogs(name);
    const path = join(app.getPath('userData'), name);
    const headers = desktopIdentityHeaders();
    const selected = new FailureQueue(path, async body => {
      if (address !== serverAddress() || sendTimer || Date.now() < nextBatchAt) return 0;
      nextBatchAt = Date.now() + SEND_DELAY_MS;
      const response = await fetch(address + '/api/client-events', {
        method: 'POST', body, redirect: 'error', headers: { ...headers, 'content-type': 'application/json' },
        signal: AbortSignal.timeout(SEND_LIMIT_MS),
      });
      return response.status;
    }, async () => {
      const query = new URLSearchParams({ failures: '1', device_id: id, limit: '1' });
      const response = await fetch(address + '/api/connection-records?' + query, {
        headers, redirect: 'error', signal: AbortSignal.timeout(SEND_LIMIT_MS),
      });
      return response.ok && Array.isArray((await response.json()).sources);
    });
    failures = selected;
    setReporter(cause => {
      if (cause === 'interrupted') selected.noteQuit();
      else selected.report(cause);
    });
    void selected.start();
  } catch { /* An unavailable identity or data folder cannot prevent startup. */ }
}

let queue: NativeEvent[] | null = null;
let sendTimer: NodeJS.Timeout | null = null;

function events(): NativeEvent[] {
  return queue ??= readJson<NativeEvent[]>(EVENTS_FILE) ?? [];
}

/** The events belong to one server. After a change of server or Remove, none of them goes on. */
export function forgetConnectionLog(): void {
  removeJson(EVENTS_FILE);
  queue = [];
}

function record(event: Omit<NativeEvent, 'at'>): void {
  const list = events();
  list.push({ at: Date.now(), ...event });
  if (list.length > MAX_EVENTS) list.splice(0, list.length - MAX_EVENTS);
  writeJson(EVENTS_FILE, list);
  scheduleSend(SEND_DELAY_MS);
}

function scheduleSend(delay: number): void {
  if (sendTimer) return;
  sendTimer = setTimeout(() => { sendTimer = null; void send(); }, delay);
  sendTimer.unref();
}

/** Node's own fetch, as the notification stream uses, so a failed send is never a relay failure. */
async function send(): Promise<void> {
  const address = serverAddress();
  const list = events();
  const batch = list.slice(0, MAX_BATCH);
  if (!address || batch.length === 0) return;
  if (Date.now() < nextBatchAt) { scheduleSend(nextBatchAt - Date.now()); return; }
  nextBatchAt = Date.now() + SEND_DELAY_MS;
  let status: number;
  try {
    const response = await fetch(`${address}/api/client-events`, {
      method: 'POST',
      headers: { ...desktopIdentityHeaders(), 'content-type': 'application/json' },
      body: JSON.stringify({ version: 1, events: batch }),
      signal: AbortSignal.timeout(SEND_LIMIT_MS),
    });
    status = response.status;
  } catch {
    scheduleSend(RETRY_MS);
    return;
  }
  // The log was forgotten during the send, so this answer is not about the events that wait now.
  if (queue !== list) return;
  // Any 2xx means stored. A refused shape (400, 413, 422) can never succeed, so that batch is
  // dropped like a stored one. A 429 or 503 keeps the batch.
  const stored = status >= 200 && status < 300;
  if (!stored && ![400, 413, 422].includes(status)) { scheduleSend(status === 429 ? TOO_MANY_BATCHES_MS : RETRY_MS); return; }
  // Newer events may have joined the queue during the send. The sent ones are the oldest.
  queue = list.slice(batch.length);
  writeJson(EVENTS_FILE, queue);
  if (queue.length > 0) scheduleSend(SEND_DELAY_MS);
}

export function startPowerLog(): void {
  powerMonitor.on('suspend', () => {
    workspace?.suspend();
    record({ kind: 'power', power: 'suspend' });
  });
  powerMonitor.on('resume', () => record({ kind: 'power', power: 'resume' }));
  powerMonitor.on('lock-screen', () => record({ kind: 'power', power: 'lock' }));
  powerMonitor.on('unlock-screen', () => record({ kind: 'power', power: 'unlock' }));
}

// --- Chromium net-log -----------------------------------------------------------------
// A switch for a day of detailed network recording, written to the app's logs folder.

const NET_LOG_STATE_FILE = 'net-log.json';
const NET_LOG_DURATION_MS = 24 * 60 * 60 * 1000;
const NET_LOG_MAX_BYTES = 100 * 1024 * 1024;
let netLogTimer: NodeJS.Timeout | null = null;

function netLogPath(): string {
  return join(app.getPath('logs'), 'net-log.json');
}

export function netLogIsOn(): boolean {
  return netLog.currentlyLogging;
}

/** Start logging until the stored end time. A restart inside that time carries on. */
export async function resumeNetLog(onEnd: () => void): Promise<void> {
  const until = readJson<{ until?: number }>(NET_LOG_STATE_FILE)?.until;
  if (typeof until === 'number' && until > Date.now()) await beginNetLog(until, onEnd);
}

async function beginNetLog(until: number, onEnd: () => void): Promise<void> {
  mkdirSync(app.getPath('logs'), { recursive: true });
  await netLog.startLogging(netLogPath(), { captureMode: 'default', maxFileSize: NET_LOG_MAX_BYTES });
  netLogTimer = setTimeout(() => { void endNetLog().then(onEnd); }, Math.max(0, until - Date.now()));
  netLogTimer.unref();
}

export async function startNetLogForADay(onEnd: () => void): Promise<void> {
  if (netLogIsOn()) return;
  const until = Date.now() + NET_LOG_DURATION_MS;
  writeJson(NET_LOG_STATE_FILE, { until });
  rmSync(netLogPath(), { force: true });
  await beginNetLog(until, onEnd);
}

export async function endNetLog(): Promise<void> {
  if (netLogTimer) clearTimeout(netLogTimer);
  netLogTimer = null;
  writeJson(NET_LOG_STATE_FILE, {});
  if (netLog.currentlyLogging) await netLog.stopLogging();
}

/** What went out and what ran, for one conversation. It is saved before and after each effect. */
import { randomUUID } from 'node:crypto';
import { closeSync, fsyncSync, openSync, readFileSync, renameSync, writeSync } from 'node:fs';
import { join } from 'node:path';

export interface SavedRequest {
  /** The ID of its write. The home does a write with one ID only one time. */
  readonly write_id: string;
  /** Absent: it began, and we do not know its end. */
  readonly result?: string;
}
/** What the turn did so far, also over a restart. */
export interface TurnFacts {
  /** A request changed something, or it is not known if it did. */
  readonly changed: boolean;
  /** The Worker was told that its turn changed nothing. */
  readonly reminded: boolean;
}
export const NEW_TURN: TurnFacts = { changed: false, reminded: false };
export interface OpenMessage {
  readonly number: number;
  readonly text: string;
  /** The Stage of the Ticket when the message went out. */
  readonly stage: string;
  /** A program tried to send it, so the task can have it. */
  readonly tried: boolean;
  readonly sent: boolean;
  /** Absent in a record of an earlier version. */
  readonly sent_ms?: number;
  readonly stopped: boolean;
  /** A filed proposal can still take one recap from this reply. */
  readonly recap_due?: boolean;
  readonly stage_ended?: boolean;
  /** Saved before its first request runs. A second, different answer runs nothing. */
  readonly answer?: string;
  /** By the place of the request in the answer, from 1. */
  readonly requests: Readonly<Record<string, SavedRequest>>;
}
export interface Facts {
  readonly task:
    | null
    /** A start went out, and its end is not known yet. */
    | { readonly tries: number }
    | { readonly id: string };
  readonly last_number: number;
  /** The words of the User that are in no message yet. */
  readonly waiting_words?: string;
  /** Absent in a record of an earlier version. */
  readonly turn?: TurnFacts;
  /** Until its results are in the next message. */
  readonly open: OpenMessage | null;
}
const EMPTY: Facts = { task: null, last_number: 0, open: null };

export interface TaskRecord {
  readonly facts: Facts;
  save(change: Partial<Facts>): void;
  save_open(change: Partial<OpenMessage>): void;
}
/**
 * The newest program holds the record. One that is left of an earlier start cannot save, and each
 * message and each request is saved first, so a task has one sender.
 */
export function open_record(folder: string): TaskRecord {
  const file = join(folder, 'record.json');
  const flush = (path: string, write?: string) => {
    const handle = openSync(path, write === undefined ? 'r' : 'w', 0o600);
    try {
      if (write !== undefined) writeSync(handle, write);
      fsyncSync(handle);
    } finally {
      closeSync(handle);
    }
  };
  const holder = randomUUID();
  const holder_file = join(folder, 'holder');
  flush(holder_file, holder);
  // Only now, because an earlier program could save until here.
  let facts = EMPTY;
  try {
    facts = JSON.parse(readFileSync(file, 'utf8')) as Facts;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
  const save = (change: Partial<Facts>) => {
    if (readFileSync(holder_file, 'utf8') !== holder)
      throw new Error('A newer program has this conversation now.');
    const next = { ...facts, ...change };
    flush(`${file}.new`, JSON.stringify(next));
    renameSync(`${file}.new`, file);
    flush(folder);
    facts = next;
  };
  return {
    get facts() {
      return facts;
    },
    save,
    save_open(change) {
      if (facts.open) save({ open: { ...facts.open, ...change } });
    },
  };
}

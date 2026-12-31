/**
 * How the User wants The Boss and the Managers to work with them, in one text. The memory writes it. The
 * User reads, changes and locks it.
 */
import { isDeepStrictEqual } from 'node:util';
import { PlannerError, type Principal } from '../../core/contracts.ts';
import type { Database, ReadSql, TransactionSql } from '../../core/database/contracts.ts';
import { needs_a_yes } from '../../shared/workflow.ts';
import type {
  WaitingWorkingText,
  WorkingText,
  WorkingTextChange,
  WorkingTextVersion,
} from '../contracts.ts';

const START = '[How to work with the User]';
const END = '[/How to work with the User]';
const frame = (words: string) => `${START}\n${words}\n${END}`;
const GONE_WORDS = 'The text of this kind that you got before does not count any more.';
const GONE = frame(GONE_WORDS);

export class WorkingTextStore {
  readonly #database: Database;
  readonly #now: () => Date;
  constructor(database: Database, now: () => Date) {
    this.#database = database;
    this.#now = now;
  }
  read(): WorkingText {
    return this.#database.read(read);
  }
  /** Of the User. */
  change(change: WorkingTextChange): void {
    this.#database.write((tx) => {
      const present = read(tx);
      const { text, versions, waiting } = present;
      if ('locked' in change) return write(tx, { ...present, locked: change.locked });
      if ('use' in change) {
        if (present.locked || !isDeepStrictEqual(waiting, change.use))
          throw new PlannerError('revision_conflict', 'The memory wrote a newer text');
        return this.#save(tx, present, { ...change.use, saved_by: 'memory' });
      }
      if ('back_to' in change) {
        const old = versions.find(({ version }) => version === change.back_to);
        if (!old || old === versions[0])
          throw new PlannerError('not_found', 'There is no such older version');
        const reason = `You went back to version ${old.version}.`;
        return this.#save(tx, present, {
          text: old.text,
          reason,
          saved_by: 'owner',
          went_back_to: old.version,
        });
      }
      if (text !== change.replaces)
        throw new PlannerError('revision_conflict', 'The memory wrote a newer text');
      if (text !== change.text.trim())
        this.#save(tx, present, { text: change.text.trim(), reason: null, saved_by: 'owner' });
    });
  }
  /**
   * The memory wrote this from `seen`, and an empty text takes the text away. False when somebody
   * changed the text while the model wrote.
   */
  save_learned(seen: WorkingText, written: WaitingWorkingText): boolean {
    return this.#database.write((tx) => {
      const present = read(tx);
      const same = (one: WorkingText) => [one.text, one.locked, one.versions];
      if (!isDeepStrictEqual(same(present), same(seen))) return false;
      this.#take(tx, present, written.text === present.text ? null : written);
      return true;
    });
  }
  /** A waiting text goes into use as soon as neither a lock nor the User holds it. */
  use_free(): void {
    this.#database.write((tx) => {
      const present = read(tx);
      if (present.waiting) this.#take(tx, present, present.waiting);
    });
  }
  /**
   * What The Boss or a Manager must get now in this conversation. Null when `has`, what it still knows,
   * has it. That the text does not count any more comes once, however old the text is.
   */
  for_agent(
    { kind, id }: Principal,
    conversation_id: string,
    has: readonly string[],
  ): string | null {
    if (kind !== 'chief' && kind !== 'manager') return null;
    const { works, present } = this.#database.read((sql) => ({
      works: sql.get('SELECT 1 FROM managers WHERE id=? AND settled=0 AND archived_at IS NULL', [
        id,
      ]),
      present: read(sql),
    }));
    if (works === undefined) return null;
    if (!present.text) {
      const told = present.versions.length
        ? this.#database.read((sql) => newest_told(sql, conversation_id))
        : null;
      return told === null || told.includes(GONE_WORDS) ? null : GONE;
    }
    const last = has.findLast((text) => text.includes(START));
    const day = new Date(present.versions[0]!.saved_at * 1000).toISOString().slice(0, 10);
    const text = frame(
      `Regular Staff wrote this from the words of the User. It says how they want you to work with them.

${present.text}

It takes the place of an older text of this kind. If a rule in your own files says something else about how to write or how to work, follow this text, unless the User said the other thing after ${day}.

Do not copy this text into your files.`,
    );
    return last?.includes(text) ? null : text;
  }

  #take(tx: TransactionSql, present: WorkingText, written: WaitingWorkingText | null): void {
    if (!written || present.locked || needs_a_yes(written.reason, present.versions))
      return write(tx, { ...present, waiting: written });
    this.#save(tx, present, { ...written, saved_by: 'memory' });
  }
  #save(
    tx: TransactionSql,
    present: WorkingText,
    next: Omit<WorkingTextVersion, 'version' | 'saved_at'>,
  ): void {
    const [newest] = present.versions;
    const saved_at = Math.floor(this.#now().getTime() / 1000);
    const version = { ...next, version: (newest?.version ?? 0) + 1, saved_at };
    // The memory wrote the waiting text from the old one, so using it would undo this change.
    write(tx, { ...present, waiting: null, versions: [version, ...present.versions] });
  }
}

/** The newest event of this conversation that brought such a text, also from before a compaction. */
const newest_told = (sql: ReadSql, conversation_id: string): string | null =>
  sql.get<{ payload: string }>(
    `SELECT payload FROM conversation_events WHERE conversation_id=? AND kind='prompt'
     AND json_extract(payload,'$.memory_pages') IS NOT NULL AND instr(payload,?)>0
     ORDER BY sequence DESC LIMIT 1`,
    [conversation_id, START],
  )?.payload ?? null;

type Saved = Omit<WorkingText, 'text'>;
function read(sql: ReadSql): WorkingText {
  const row = sql.get<{ saved: string }>('SELECT saved FROM working_text');
  const saved: Saved = row
    ? (JSON.parse(row.saved) as Saved)
    : { locked: false, waiting: null, versions: [] };
  return { ...saved, text: saved.versions[0]?.text ?? '' };
}
function write(tx: TransactionSql, { locked, waiting, versions }: WorkingText): void {
  const saved: Saved = { locked, waiting, versions };
  tx.run('INSERT OR REPLACE INTO working_text(id,saved) VALUES(1,?)', [JSON.stringify(saved)]);
}

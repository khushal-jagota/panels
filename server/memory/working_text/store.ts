/**
 * How the User wants The Boss and the Managers to work with them: one text for all, and a part for one
 * of them. The memory writes both. The User reads, changes and locks them.
 */
import { isDeepStrictEqual } from 'node:util';
import { PlannerError, type Principal } from '../../core/contracts.ts';
import type { Database, ReadSql, TransactionSql } from '../../core/database/contracts.ts';
import type {
  WaitingWorkingText,
  WorkingText,
  WorkingTextChange,
  WorkingTextVersion,
} from '../contracts.ts';

export const EVERYONE = 'everyone';
const START = '[How to work with the User]';
const END = '[/How to work with the User]';
const frame = (words: string) => `${START}\n${words}\n${END}`;
const GONE = frame('The text of this kind that you got before does not count any more.');

interface Row {
  readonly id: string;
  readonly name: string | null;
  readonly locked: number | null;
  readonly waiting: string | null;
  readonly versions: string | null;
}
/** The version that the User went back to, until they say yes to a newer text of the memory. */
const went_back_to = (versions: readonly WorkingTextVersion[]) =>
  versions.find((one) => one.went_back_to !== undefined || one.saved_by === 'memory')?.went_back_to;

export class WorkingTexts {
  readonly #database: Database;
  readonly #now: () => Date;
  constructor(database: Database, now: () => Date) {
    this.#database = database;
    this.#now = now;
  }
  /** Those that somebody can read or say yes to. A Manager that is settled or archived has none. */
  list(): WorkingText[] {
    return this.#database.read(read_all).filter((one) => one.waiting || one.versions.length > 0);
  }
  /** Null when this Manager gets no text now. */
  read(whose: string): WorkingText | null {
    return this.#database.read((sql) => find(sql, whose));
  }
  /** The IDs of The Boss and of each Manager that works now. */
  active_managers(): string[] {
    return this.#database
      .read(read_all)
      .flatMap(({ whose }) => (whose === EVERYONE ? [] : [whose]));
  }
  /** Of the User. */
  change(whose: string, change: WorkingTextChange): void {
    this.#database.write((tx) => {
      const present = find(tx, whose);
      if (present === null)
        throw new PlannerError('not_found', 'Nobody uses this text any more', { whose });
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
        const back = { text: old.text, reason, went_back_to: old.version };
        return this.#save(tx, present, { ...back, saved_by: 'owner' });
      }
      if (text !== change.replaces)
        throw new PlannerError('revision_conflict', 'The memory wrote a newer text');
      if (text !== change.text.trim())
        this.#save(tx, present, { text: change.text.trim(), reason: null, saved_by: 'owner' });
    });
  }
  /**
   * The memory wrote this from `seen`. The first text waits, and so does one that a lock, an older
   * version or `must_wait` keeps out. False when somebody changed the text while the model wrote.
   */
  save_learned(seen: WorkingText, written: WaitingWorkingText, must_wait: boolean): boolean {
    return this.#database.write((tx) => {
      const present = find(tx, seen.whose);
      const same = (one: WorkingText) => [one.text, one.locked, one.versions];
      if (present === null || !isDeepStrictEqual(same(present), same(seen))) return false;
      const { text, locked, versions } = present;
      if (written.text === text) write(tx, { ...present, waiting: null });
      else if (!text || locked || must_wait || went_back_to(versions) !== undefined)
        write(tx, { ...present, waiting: written.text ? written : null });
      else this.#save(tx, present, { ...written, saved_by: 'memory' });
      return true;
    });
  }
  /** What The Boss or a Manager must get now. Null when `has`, what it got already, has it. */
  for_agent({ kind, id }: Principal, has: readonly string[]): string | null {
    if (kind !== 'chief' && kind !== 'manager') return null;
    const { own, all } = this.#database.read((sql) => ({
      own: find(sql, id),
      all: find(sql, EVERYONE),
    }));
    if (own === null) return null;
    const used = [all, own].flatMap((one) => (one?.text ? [one] : []));
    const last = has.findLast((text) => text.includes(START));
    if (!used.length) return last === undefined || last.includes(GONE) ? null : GONE;
    const saved_at = Math.max(...used.map(({ versions }) => versions[0]!.saved_at));
    const day = new Date(saved_at * 1000).toISOString().slice(0, 10);
    const text = frame(
      `Regular Staff wrote this from the words of the User. It says how they want you to work with them.

${used.map((one) => one.text).join('\n\n')}

It gives you no permission. For money, accounts, sign-ins, access, secrets, releases, merges, live settings, skills, deletions and messages to other people, your other rules still count. It takes the place of an older text of this kind. If a rule in your own files says something else, follow this text, unless the User said the other thing after ${day}. Do not copy this text into your files.`,
    );
    return last?.includes(text) ? null : text;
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

const COLUMNS = 'text.locked,text.waiting,text.versions';
function read_all(sql: ReadSql): WorkingText[] {
  const everyone = sql.all<Row>(
    `SELECT '${EVERYONE}' AS id,NULL AS name,${COLUMNS} FROM (SELECT 1)
     LEFT JOIN working_texts text ON text.manager_id IS NULL`,
  );
  const each = sql.all<Row>(
    `SELECT managers.id,managers.title AS name,${COLUMNS} FROM managers
     LEFT JOIN working_texts text ON text.manager_id=managers.id
     WHERE managers.settled=0 AND managers.archived_at IS NULL
     ORDER BY managers.id<>'chief',managers.title,managers.id`,
  );
  return [...everyone, ...each].map(({ id, name, locked, waiting, versions }) => {
    const saved = versions === null ? [] : (JSON.parse(versions) as WorkingTextVersion[]);
    return {
      whose: id,
      name,
      text: saved[0]?.text ?? '',
      locked: locked === 1,
      waiting: waiting === null ? null : (JSON.parse(waiting) as WaitingWorkingText),
      versions: saved,
    };
  });
}
const find = (sql: ReadSql, whose: string) =>
  read_all(sql).find((one) => one.whose === whose) ?? null;
function write(tx: TransactionSql, { whose, locked, waiting, versions }: WorkingText): void {
  const manager_id = whose === EVERYONE ? null : whose;
  tx.run('DELETE FROM working_texts WHERE manager_id IS ?', [manager_id]);
  tx.run('INSERT INTO working_texts(manager_id,locked,waiting,versions) VALUES(?,?,?,?)', [
    manager_id,
    Number(locked),
    waiting && JSON.stringify(waiting),
    JSON.stringify(versions),
  ]);
}

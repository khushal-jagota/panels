/** What a person chose: person, name and value. `docs/dates.md` explains it. */
import type { ReadSql, TransactionSql } from '../core/database/contracts.ts';
import type { Person } from '../shared/identity.ts';

type Json = string | number | boolean | null | readonly Json[] | { readonly [key: string]: Json };

/** Runs inside the write that changes the choice, so what it saves goes in or out with it. */
export interface ChoiceListener {
  readonly name: string;
  changed(tx: TransactionSql, person: Person, value: Json | undefined): void;
}
export interface PersonChoices {
  /** Undefined if this person did not choose. */
  read(sql: ReadSql, person: Person, name: string): Json | undefined;
  write(tx: TransactionSql, person: Person, name: string, value: Json): void;
}

export function person_choices(listeners: readonly ChoiceListener[]): PersonChoices {
  const read: PersonChoices['read'] = (sql, person, name) => {
    const row = sql.get<{ value: string }>(
      'SELECT value FROM person_choices WHERE person_id=? AND name=?',
      [person.id, name],
    );
    return row && (JSON.parse(row.value) as Json);
  };
  return {
    read,
    write(tx, person, name, value) {
      if (JSON.stringify(read(tx, person, name)) === JSON.stringify(value)) return;
      tx.run(
        `INSERT INTO person_choices(person_id,name,value) VALUES(?,?,?)
         ON CONFLICT(person_id,name) DO UPDATE SET value=excluded.value`,
        [person.id, name, JSON.stringify(value)],
      );
      for (const listener of listeners)
        if (listener.name === name) listener.changed(tx, person, value);
    },
  };
}

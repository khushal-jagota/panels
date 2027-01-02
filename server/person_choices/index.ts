/** What a person chose: person, name and value. `docs/dates.md` explains it. */
import type { ReadSql, TransactionSql } from '../core/database/contracts.ts';
import type { Person } from '../shared/identity.ts';

type Json = string | number | boolean | readonly Json[] | { readonly [key: string]: Json };

/** Null if this person did not choose. */
export function read_choice(sql: ReadSql, person: Person, name: string): Json | null {
  const row = sql.get<{ value: string }>(
    'SELECT value FROM person_choices WHERE person_id=? AND name=?',
    [person.id, name],
  );
  return row ? (JSON.parse(row.value) as Json) : null;
}
/** Null takes the choice back. */
export function write_choice(
  tx: TransactionSql,
  person: Person,
  name: string,
  value: Json | null,
): void {
  if (value === null)
    tx.run('DELETE FROM person_choices WHERE person_id=? AND name=?', [person.id, name]);
  else
    tx.run(
      `INSERT INTO person_choices(person_id,name,value) VALUES(?,?,?)
       ON CONFLICT(person_id,name) DO UPDATE SET value=excluded.value`,
      [person.id, name, JSON.stringify(value)],
    );
}

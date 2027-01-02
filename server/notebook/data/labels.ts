import type { ReadSql, TransactionSql } from '../../core/database/contracts.ts';
import type { LabelSettings } from '../../shared/notebook.ts';

interface LabelRow {
  label_id: string;
  name: string;
  icon: string;
  facts: string;
}
export type SavedLabel = LabelSettings & { readonly id: string };
const from_row = ({ label_id, name, icon, facts }: LabelRow): SavedLabel => ({
  id: label_id,
  name,
  icon,
  facts: JSON.parse(facts) as string[],
});
/** The oldest first. */
export const all_labels = (sql: ReadSql): SavedLabel[] =>
  sql
    .all<LabelRow>(
      'SELECT label_id,name,icon,facts FROM notebook_labels WHERE deleted=0 ORDER BY number',
    )
    .map(from_row);
export function label_with_id(sql: ReadSql, id: string): SavedLabel | null {
  const row = sql.get<LabelRow>(
    'SELECT label_id,name,icon,facts FROM notebook_labels WHERE deleted=0 AND label_id=?',
    [id],
  );
  return row ? from_row(row) : null;
}
/** Also if somebody deleted it. */
export const label_was_there = (sql: ReadSql, id: string): boolean =>
  sql.get('SELECT 1 FROM notebook_labels WHERE label_id=?', [id]) !== undefined;
/** One that was deleted comes back to its old place, and its pages have it again. */
export function add_label(tx: TransactionSql, id: string, label: LabelSettings): void {
  tx.run(
    `INSERT INTO notebook_labels(label_id,name,icon,facts) VALUES (?,?,?,?)
     ON CONFLICT(label_id) DO UPDATE SET name=excluded.name,icon=excluded.icon,
       facts=excluded.facts,deleted=0`,
    [id, label.name, label.icon, JSON.stringify(label.facts)],
  );
}
export function save_label(tx: TransactionSql, id: string, label: LabelSettings): void {
  tx.run('UPDATE notebook_labels SET name=?,icon=?,facts=? WHERE label_id=?', [
    label.name,
    label.icon,
    JSON.stringify(label.facts),
    id,
  ]);
}
/** Its pages keep the id and show no label. */
export const delete_label = (tx: TransactionSql, id: string): void =>
  void tx.run('UPDATE notebook_labels SET deleted=1 WHERE label_id=?', [id]);

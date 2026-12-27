import type { ReadSql, TransactionSql } from '../../core/database/contracts.ts';
import type { PressAnswer } from '../../shared/pages.ts';

export function saved_answer(sql: ReadSql, press_id: string): PressAnswer | null {
  const row = sql.get<{ answer: string }>('SELECT answer FROM button_presses WHERE press_id=?', [
    press_id,
  ]);
  return row ? (JSON.parse(row.answer) as PressAnswer) : null;
}
/** Call it in the transaction that does the work, so that a press is saved only with its work. */
export function save_answer(tx: TransactionSql, press_id: string, answer: PressAnswer): void {
  tx.run('INSERT INTO button_presses(press_id,answer) VALUES(?,?)', [
    press_id,
    JSON.stringify(answer),
  ]);
}

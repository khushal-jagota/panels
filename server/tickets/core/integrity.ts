import type { TransactionSql } from '../../core/database/contracts.ts';
import { PlannerError } from '../../core/contracts.ts';
import { changed_integrity_errors } from '../data/index.ts';
import { apply } from './apply.ts';

export function record_ticket_integrity(tx: TransactionSql, now: number): PlannerError[] {
  const issues: PlannerError[] = [];
  for (const { ticket_id, reason } of changed_integrity_errors(tx)) {
    apply(tx, 'integrity_recorded', ticket_id, { reason, now });
    if (reason)
      issues.push(
        new PlannerError('validation', 'Ticket integrity failure', { ticket_id, reason }),
      );
  }
  return issues;
}

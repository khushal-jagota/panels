/**
 * The stored label "on the home" (`locale`) of each Ticket follows the home mark after a server
 * move. It runs beside the switch, not in it: a Ticket that cannot be written must never stop a new
 * server from taking over. Each start and each retry look for labels that are still wrong.
 */
import type { Database } from '../../core/database/contracts.ts';
import type { WriteAdmission } from '../../environments/write_admission.ts';
import { apply } from './apply.ts';
import { tickets_with_old_home_label } from '../data/index.ts';
import { HOME_LABEL_CLOSED_RETRY_MS, HOME_LABEL_RETRY_MS } from '../locale_configuration.ts';

/** One pass over the wrong labels, one Ticket in each step. A failed Ticket waits for the next pass. */
export function start_home_labels(
  database: Database,
  admission: Pick<WriteAdmission, 'lease'>,
): () => void {
  let timer: NodeJS.Timeout;
  let waiting: string[] | null = null;
  let failed = false;
  const schedule = (delay: number) => {
    timer = setTimeout(tick, delay).unref();
  };
  function tick(): void {
    let id: string | undefined;
    try {
      admission.lease('write', (admitted) => {
        // A held server waits here until its commit. The mark changes with that commit.
        if (!admitted) {
          waiting = null;
          return schedule(HOME_LABEL_CLOSED_RETRY_MS);
        }
        waiting ??= database.read(tickets_with_old_home_label);
        id = waiting.shift();
        if (id !== undefined) {
          const ticket_id = id;
          database.write((tx) =>
            apply(tx, 'home_moved', ticket_id, { now: Math.floor(Date.now() / 1000) }),
          );
          return schedule(0);
        }
        waiting = null;
        if (failed) schedule(HOME_LABEL_RETRY_MS);
        failed = false;
      });
    } catch (error) {
      console.error('The home label could not be corrected', id ?? 'any Ticket', error);
      failed = true;
      schedule(id === undefined ? HOME_LABEL_RETRY_MS : 0);
    }
  }
  schedule(0);
  return () => clearTimeout(timer);
}

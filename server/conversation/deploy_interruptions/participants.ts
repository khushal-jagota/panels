/** The record keeps one transaction and one epoch rotation for every composition. */
import type { RecordParticipants } from '../record/contracts.ts';
import { read_manifests } from './files.ts';
import {
  reconcile,
  bind_delivery,
  admit_bound_delivery,
  settle_delivery,
  admit_recovery,
} from './data.ts';
export function deployment_participants(db_path: string): RecordParticipants {
  const manifests = read_manifests(db_path);
  return {
    reconcile_deployment: (tx, now, context) => reconcile(tx, manifests, now, context?.open_runs),
    bind_interruption_delivery: (
      tx,
      conversation_id,
      turn_number,
      references,
      identities,
      senders,
    ) =>
      bind_delivery(tx, conversation_id, turn_number, references, identities ?? undefined, senders),
    admit_bound_recovery: admit_bound_delivery,
    settle_delivery: (tx, conversation_id, settlement) =>
      settle_delivery(tx, conversation_id, settlement.facts, settlement),
    admit_recovery,
  };
}

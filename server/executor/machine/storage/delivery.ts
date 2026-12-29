import type { ItemRow, OutboxDeliveryState } from './contracts.ts';

interface StoredPayload {
  payload: unknown;
  delivery?: OutboxDeliveryState;
  /** Beside `delivery`, because an older runtime reads `delivery` and must survive a rollback. */
  delivery_contact_ms?: number;
  /** Only a relayed command has it: when the agent gave it, by the wall clock. */
  relayed_at_ms?: number;
  /** The caller asked to keep the answer until it says that it has it. */
  keep_answer?: true;
}
export function stored_payload(row: Pick<ItemRow, 'payload_json'>): StoredPayload {
  return JSON.parse(row.payload_json.toString('utf8')) as StoredPayload;
}
export function delivery_state(row: Pick<ItemRow, 'payload_json'>): OutboxDeliveryState {
  return (
    stored_payload(row).delivery ?? {
      file_refusals: [],
      failure: null,
    }
  );
}
export function delivery_diagnostics(row: Pick<ItemRow, 'payload_json'>): boolean {
  const state = delivery_state(row);
  return state.failure !== null || state.file_refusals.length !== 0;
}
/** JSON functions accept text on every supported SQLite version. */
export const NO_DELIVERY_DIAGNOSTICS =
  "COALESCE(json_extract(CAST(payload_json AS TEXT),'$.delivery.failure'),'')='' AND COALESCE(json_array_length(CAST(payload_json AS TEXT),'$.delivery.file_refusals'),0)=0";
/** An answered item that no caller and no diagnostic still needs. */
export const NO_LONGER_NEEDED = `receipt_json IS NOT NULL AND ${NO_DELIVERY_DIAGNOSTICS} AND json_extract(CAST(payload_json AS TEXT),'$.keep_answer') IS NULL`;

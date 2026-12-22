export interface ItemRow {
  sequence: number;
  submission_id: string;
  conversation_id: string;
  child_id: string;
  kind: string;
  payload_json: Buffer;
  receipt_json: Buffer | null;
}
export type SyncedFileScope = 'ticket' | 'manager';
export interface HomeFileRow {
  owner_id: string;
  relative_path: string;
  byte_count: number;
  modified_ns: bigint;
  sha256: string;
}
export interface ItemColumns {
  submission_id?: string;
  conversation_id: string;
  child_id: string;
  kind: string;
}
export interface OutboxClock {
  monotonic(): number;
  now_ns(): bigint;
}
export interface OutboxFileRefusal {
  relative_path: string;
  sha256: string;
  reason: string;
}
export interface OutboxDeliveryState {
  file_refusals: OutboxFileRefusal[];
  failure: string | null;
}
export interface OutboxDeliveryStatus {
  failed_count: number;
  refused_file_count: number;
  last_error: string | null;
}

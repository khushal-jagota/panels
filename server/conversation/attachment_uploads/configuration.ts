/** Attachment intake limits. */
import { MAX_ATTACHMENT_BYTES } from '../attachment_policy.ts';
/** The most that files not sent yet can hold. A sent file leaves this total. */
export const UNSENT_BUDGET_BYTES = 10 * 1024 * 1024 * 1024;
export const FREE_SPACE_FLOOR_BYTES = 5 * 1024 * 1024 * 1024;
export const UPLOAD_TTL_SECONDS = 24 * 60 * 60;
export const TRANSFER_CHUNK_BYTES = 256 * 1024;
export const PROGRESS_RECORD_BYTES = 8 * 1024 * 1024;
export const PROBE_TIMEOUT_SECONDS = 10;
export const PROBE_OUTPUT_BYTES = 64 * 1024;
export const CLEANUP_INTERVAL_SECONDS = 60;
export const CONTAINER_HEADER_BYTES = 4096;
export interface AttachmentUploadLimits {
  max_file_bytes: number;
  unsent_budget_bytes: number;
  free_space_floor_bytes: number;
  upload_ttl_seconds: number;
  transfer_chunk_bytes: number;
  progress_record_bytes: number;
}
export const ATTACHMENT_UPLOAD_LIMITS: Readonly<AttachmentUploadLimits> = {
  max_file_bytes: MAX_ATTACHMENT_BYTES,
  unsent_budget_bytes: UNSENT_BUDGET_BYTES,
  free_space_floor_bytes: FREE_SPACE_FLOOR_BYTES,
  upload_ttl_seconds: UPLOAD_TTL_SECONDS,
  transfer_chunk_bytes: TRANSFER_CHUNK_BYTES,
  progress_record_bytes: PROGRESS_RECORD_BYTES,
};

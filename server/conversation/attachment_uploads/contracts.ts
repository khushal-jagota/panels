/** Canonical attachment upload values. */
export type DestinationKind = 'chief' | 'manager' | 'ticket' | 'conversation' | 'owner';
export type UploadState =
  'reserved' | 'transferring' | 'ready' | 'admitted' | 'linked' | 'failed' | 'cancelled';
export interface UploadDestination {
  readonly kind: DestinationKind;
  readonly id: string;
  readonly expected_conversation_id: string | null;
  readonly message_scope?: string;
}
export interface ReserveAttachmentUpload {
  readonly destination: UploadDestination;
  readonly filename: string;
  readonly byte_count: number;
  /** A file that a proposal shows has no size limit. */
  readonly any_size?: boolean;
}
export interface AttachmentUploadStatus {
  upload_id: string;
  destination: UploadDestination;
  filename: string;
  byte_count: number;
  received_bytes: number;
  state: UploadState;
  media_type: string | null;
  expires_at: number;
  error: string | null;
  /** Why a ready video is only a plain file, and what the person can do. */
  notice: string | null;
}
export interface CheckedAttachmentUpload {
  readonly upload_id: string;
  readonly destination: UploadDestination;
  readonly sender_message_id: string;
  readonly conversation_id: string | null;
}
export type AttachmentUploadOutcome = 'accepted' | 'refused' | 'uncertain';
export class AttachmentUploadError extends Error {
  readonly status_code: number;
  constructor(message: string, status_code = 400, options?: ErrorOptions) {
    super(message, options);
    this.name = 'AttachmentUploadError';
    this.status_code = status_code;
  }
}
/** Persist declared fields in order with compact JSON separators. */
export function destination_to_json(destination: UploadDestination): string {
  return JSON.stringify({
    kind: destination.kind,
    id: destination.id,
    expected_conversation_id: destination.expected_conversation_id,
    message_scope: destination.message_scope,
  });
}
export function destination_from_json(raw: string): UploadDestination {
  const value: unknown = JSON.parse(raw);
  if (value === null || typeof value !== 'object' || Array.isArray(value))
    throw new TypeError('invalid upload destination');
  const fields = value as Record<string, unknown>;
  if (
    Object.keys(fields).some(
      (key) => !['expected_conversation_id', 'id', 'kind', 'message_scope'].includes(key),
    ) ||
    (fields.message_scope !== undefined && typeof fields.message_scope !== 'string') ||
    typeof fields.kind !== 'string' ||
    !['chief', 'manager', 'ticket', 'conversation', 'owner'].includes(fields.kind) ||
    typeof fields.id !== 'string' ||
    !(
      fields.expected_conversation_id === null ||
      typeof fields.expected_conversation_id === 'string'
    )
  ) {
    throw new TypeError('invalid upload destination');
  }
  return {
    kind: fields.kind as DestinationKind,
    id: fields.id,
    expected_conversation_id: fields.expected_conversation_id,
    ...(typeof fields.message_scope === 'string' ? { message_scope: fields.message_scope } : {}),
  };
}

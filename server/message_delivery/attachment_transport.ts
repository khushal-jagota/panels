export const MESSAGE_ATTACHMENT_PATH = '/api/message-attachments';
export const EXECUTOR_MESSAGE_ATTACHMENT_PATH = '/api/executor/message-attachments';
export const ATTACHMENT_RUN_HEADER = 'x-regular-staff-attachment-run';
export const ATTACHMENT_CHILD_HEADER = 'x-regular-staff-attachment-child';

export function message_attachment_path(
  prefix: string,
  target: { kind: string; id: string },
  message_id: string,
  filename: string,
  /** For a file that a proposal shows. */
  any_size = false,
): string {
  const params = new URLSearchParams({ kind: target.kind, id: target.id, message_id, filename });
  if (any_size) params.set('any_size', 'true');
  return prefix + '?' + params;
}

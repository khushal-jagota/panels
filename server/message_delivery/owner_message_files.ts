import type { SentPiece, SentUploadPiece } from '../conversation/http.ts';
import { PlannerError } from '../core/contracts.ts';
import { line_reference, split_message_lines } from '../shared/message_lines.ts';

export const comparison_caption = (label: string) =>
  label === 'Compare before' || label === 'Compare after';

export interface AttachedFile {
  readonly upload_id: string;
  readonly filename: string;
}

export function repeated_file_name(names: readonly string[]): string | null {
  return names.find((name, at) => names.indexOf(name) !== at) ?? null;
}
export const repeated_file_sentence = (name: string) =>
  `Two attached files have the name "${name}". Rename one of them.`;

function decoded(address: string): string {
  try {
    return decodeURIComponent(address);
  } catch {
    return address;
  }
}

/** The words and files of a message to the User, in the order that every client draws. */
export function owner_message_pieces(message: string, files: readonly AttachedFile[]): SentPiece[] {
  const repeated = repeated_file_name(files.map((file) => file.filename));
  if (repeated !== null) throw new PlannerError('validation', repeated_file_sentence(repeated));
  const waiting = new Map(files.map((file) => [file.filename, file]));
  const upload = (file: AttachedFile): SentUploadPiece => ({
    piece: 'attachment_upload',
    upload_id: file.upload_id,
  });
  const placed = split_message_lines(message, (line) => {
    const reference = line_reference(line);
    const address = reference?.address;
    if (address === undefined) return null;
    const file = waiting.get(address) ?? waiting.get(decoded(address));
    if (file === undefined) return null;
    waiting.delete(file.filename);
    const caption = reference?.image ? reference.label : '';
    return comparison_caption(caption) ? { ...upload(file), caption } : upload(file);
  });
  return [
    ...placed.map((part): SentPiece =>
      typeof part === 'string' ? { piece: 'text', text: part } : part,
    ),
    ...[...waiting.values()].map(upload),
  ];
}

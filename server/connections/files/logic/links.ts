import { is_record } from '../../../core/records.ts';

export const FILE_ID = /^[0-9a-f]{32}(?:\.[a-z0-9]{1,16})?$/;
/** How the connector names a file that a tool gave. This link opens nowhere. */
export const CONNECTOR_FILE_LINK =
  /https?:\/\/[^\s"\\]+\/api\/files\/([0-9a-f]{32}(?:\.[a-z0-9]{1,16})?)(?![\w.])/g;
/** True if an input names a file that an agent sent to the home. */
export function takes_a_file(input: unknown): boolean {
  if (Array.isArray(input)) return input.some(takes_a_file);
  if (!is_record(input)) return false;
  return (
    (typeof input.fileId === 'string' && FILE_ID.test(input.fileId.trim())) ||
    Object.values(input).some(takes_a_file)
  );
}

/** Shared by Panels and the list service, so it imports no server code. */
import type { PackageSummary } from '../contracts.ts';
import { is_plain_line, PACKAGE_MAX_TICKET_TYPES, TEXT_LIMITS } from './limits.ts';

const record = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const short = (value: unknown, limit: number): value is string =>
  typeof value === 'string' &&
  value.trim() !== '' &&
  [...value].length <= limit &&
  is_plain_line(value);

/** The card of a package, or null if the value cannot be shown as one. */
export function package_summary(value: unknown): PackageSummary | null {
  if (!record(value) || !record(value.avatar) || !Array.isArray(value.ticket_types)) return null;
  const { title, line, avatar, colour } = value;
  const labels = value.ticket_types.map((type) =>
    record(type) && record(type.definition) ? type.definition.label : null,
  );
  if (
    !short(title, TEXT_LIMITS.title) ||
    !short(line, TEXT_LIMITS.line) ||
    !short(avatar.character, 40) ||
    !short(avatar.eyes, 40) ||
    !short(colour, 40) ||
    labels.length > PACKAGE_MAX_TICKET_TYPES ||
    !labels.every((label) => short(label, TEXT_LIMITS.ticket_type_label))
  )
    return null;
  return {
    title,
    line,
    avatar: { character: avatar.character, eyes: avatar.eyes },
    colour,
    ticket_types: labels as string[],
  };
}

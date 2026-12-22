/** Shared by Panels and the list service, so it imports no server code. */
import type { PackageSummary } from '../contracts.ts';

/** The one size limit, checked here before Publish and again by the service. */
export const PACKAGE_MAX_BYTES = 256 * 1024;
/** Titles and lines have little room on a card and on the page. */
export const TEXT_LIMITS = {
  title: 40,
  line: 100,
  how_it_works: 200,
  responsible_for: 200,
  ticket_type_line: 100,
  instruction_title: 40,
} as const;

const record = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const short = (value: unknown, limit: number): value is string =>
  typeof value === 'string' && value.trim() !== '' && [...value].length <= limit;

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
    !labels.every((label) => short(label, 80))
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

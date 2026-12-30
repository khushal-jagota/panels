/** What a request is about and who gets it, for the closed row of its card. */
import { is_record } from '../../../core/records.ts';

type Copy = 'to' | 'cc' | 'bcc';
const MOST_NAMED = 3;
const MOST_CHARACTERS = 90;
const ABOUT = ['subject', 'title', 'summary', 'name'];
/** Field names of the listed tools, as words. */
const TO =
  /^(to|to (recipients?|address(es)?|emails?|numbers?|users?|user ids?)|((extra|additional) )?(recipients?|attendees?|invitees?)( (emails?|ids?|address(es)?|user ids?))?)$/;
/** Deeper in a request, these can also say something else about a person. */
const TO_AT_THE_TOP = /^(emails?|email address(es)?|(channel|chat|room)s?( ids?)?)$/;
const ADDRESS_KEYS = ['address', 'email', 'email address', 'phone', 'id', 'user id', 'name'];
const DATE = /^\d{4}-\d\d/;

const field_words = (key: string): string =>
  key
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .toLowerCase()
    .split(/[\s_.-]+/)
    .filter(Boolean)
    .join(' ');
/** A long name keeps its end, because the address stands there. Hidden characters go away. */
function plain(text: string): string {
  const line = text.replace(/[\p{C}\s]+/gu, ' ').trim();
  return line.length > MOST_CHARACTERS
    ? `${line.slice(0, 40).trim()}…${line.slice(-40).trim()}`
    : line;
}
function copy_of(words: string, at_the_top: boolean): Copy | null {
  if (/\bbcc\b/.test(words)) return 'bcc';
  if (/^cc( (recipients?|address(es)?|emails?))?$/.test(words)) return 'cc';
  return TO.test(words) || (at_the_top && TO_AT_THE_TOP.test(words)) ? 'to' : null;
}
function people(value: unknown): string[] {
  if (Array.isArray(value)) return value.flatMap(people);
  if (typeof value === 'number') return [String(value)];
  if (typeof value === 'string') {
    // One text can hold more addresses, and a name in quotes can hold a comma.
    const parts = value.includes('@') ? (value.match(/(?:"[^"]*"|[^,;"])+/g) ?? []) : [value];
    return parts.map(plain).filter((part) => part !== '' && !DATE.test(part));
  }
  if (!is_record(value)) return [];
  const fields = new Map(Object.entries(value).map(([key, inner]) => [field_words(key), inner]));
  for (const key of ADDRESS_KEYS) {
    const [found] = people(fields.get(key));
    if (found !== undefined) return [found];
  }
  return Object.values(value).flatMap(people).slice(0, 1);
}
function gather(value: unknown, at_the_top: boolean, found: Record<Copy, Set<string>>): void {
  if (Array.isArray(value)) return value.forEach((item) => gather(item, false, found));
  if (!is_record(value)) return;
  for (const [key, inner] of Object.entries(value)) {
    const copy = copy_of(field_words(key), at_the_top);
    if (copy === null) gather(inner, false, found);
    else for (const person of people(inner)) found[copy].add(person);
  }
}
function recipients_line(found: Record<Copy, Set<string>>): string | null {
  const groups = (['to', 'cc', 'bcc'] as const).flatMap((copy) => {
    const all = [...found[copy]];
    if (all.length === 0) return [];
    // The mark and its address stay on one line.
    const mark = copy === 'to' ? '' : copy + '\u00a0';
    const more = all.length - MOST_NAMED;
    const named = all.slice(0, MOST_NAMED).map((person) => mark + person);
    return [named.join(', ') + (more > 0 ? ` and ${more} more${mark && ' ' + copy}` : '')];
  });
  if (groups.length === 0) return null;
  const line = groups.join(', ');
  return found.to.size > 0 ? `To ${line}` : line.charAt(0).toUpperCase() + line.slice(1);
}
function parsed(text: unknown): unknown {
  if (typeof text !== 'string') return text;
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

/** A direct request holds its fields in its body. */
export function request_words(
  input: string,
  direct: boolean,
): { about: string | null; recipients: string | null } {
  const whole = parsed(input);
  const request = direct && is_record(whole) ? parsed(whole.body) : whole;
  const found = { to: new Set<string>(), cc: new Set<string>(), bcc: new Set<string>() };
  gather(request, true, found);
  // An event or a message can be one step deeper.
  const places = is_record(request) ? [request, ...Object.values(request).filter(is_record)] : [];
  const about = places
    .flatMap((place) =>
      ABOUT.map((key) => place[key] ?? place[key.replace(/^./, (c) => c.toUpperCase())]),
    )
    .find((text): text is string => typeof text === 'string' && text.trim() !== '');
  return { about: about === undefined ? null : plain(about), recipients: recipients_line(found) };
}

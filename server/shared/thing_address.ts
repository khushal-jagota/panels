import { TICKET_ID_PATTERN } from '../ticket_workspaces/ticket_id_pattern.ts';

/** Something that has an address, such as an event or a Ticket. The id never changes. */
export interface Thing {
  readonly kind: string;
  readonly id: string;
}
/** `part` names a place in the thing, such as the day of a repeating event by its original start. */
export interface ThingAddress extends Thing {
  readonly part: string | null;
}
interface KindAddress {
  /** What stands before the id in a new address. */
  readonly path: string;
  /** Each form that ever stood in a link, with the id as its one group. A form never goes away. */
  readonly forms: readonly RegExp[];
  readonly has_parts: boolean;
}

/** The one list of kinds. The home and the screens both read it. */
export const THING_KINDS = {
  event: {
    path: 'calendar/event',
    forms: [/^calendar\/event\/([^/]+)$/],
    has_parts: true,
  },
  /** The list of all pages with this label. */
  label: {
    path: 'docs/label',
    forms: [/^docs\/label\/([^/]+)$/],
    has_parts: false,
  },
  list: {
    path: 'docs/list',
    forms: [/^docs\/list\/([^/]+)$/],
    has_parts: false,
  },
  page: {
    path: 'docs/page',
    forms: [/^docs\/page\/([^/]+)$/],
    has_parts: true,
  },
  ticket: {
    path: 'workspace',
    // The second form is a Ticket that was opened from its Manager.
    forms: [
      new RegExp(`^workspace/(${TICKET_ID_PATTERN})$`),
      new RegExp(`^workspace/(?:manager|item)/[^/]+/(${TICKET_ID_PATTERN})$`),
    ],
    has_parts: false,
  },
} as const satisfies Readonly<Record<string, KindAddress>>;
export type ThingKind = keyof typeof THING_KINDS;

/** The address inside the app. For a mail, put the address of the home before it. */
export function address_of(
  { kind, id }: { readonly kind: ThingKind; readonly id: string },
  part: string | null = null,
): string {
  const { path, has_parts } = THING_KINDS[kind];
  const at = part !== null && has_parts ? `?at=${encodeURIComponent(part)}` : '';
  return `#/${path}/${encodeURIComponent(id)}${at}`;
}

/**
 * Null if the text is no address of a thing. `own_origins` are the addresses of this home, because
 * a link to another home can look the same.
 */
export function read_address(
  text: string,
  own_origins: readonly string[] = [],
): (ThingAddress & { readonly kind: ThingKind }) | null {
  const origin = own_origins.find((one) => text.startsWith(`${one}/`)) ?? '';
  const [, path, query] = /^\/?#\/([^?]*)(?:\?(.*))?$/.exec(text.slice(origin.length)) ?? [];
  if (path === undefined) return null;
  for (const [kind, { forms, has_parts }] of Object.entries(THING_KINDS) as [
    ThingKind,
    KindAddress,
  ][])
    for (const form of forms) {
      const id = decoded(form.exec(path)?.[1]);
      if (id === null) continue;
      return { kind, id, part: has_parts ? new URLSearchParams(query).get('at') : null };
    }
  return null;
}
function decoded(text: string | undefined): string | null {
  if (text === undefined) return null;
  try {
    return decodeURIComponent(text);
  } catch {
    return null;
  }
}

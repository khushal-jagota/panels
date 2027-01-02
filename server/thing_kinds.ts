import { field_kind, label_kind, list_kind, page_kind, view_kind } from './notebook/index.ts';
import type { ThingKind } from './shared/thing_address.ts';
import type { Kind } from './things/index.ts';
import { ticket_kind } from './tickets/thing_kind.ts';

/**
 * Each part hands in its kinds here, also a kind without an address, such as a field. The calendar
 * hands in `event`. A reader thread asks them too, so they hold nothing of the running home.
 */
export const thing_kinds: Record<Exclude<ThingKind, 'event'>, Kind> & Record<string, Kind> = {
  ticket: ticket_kind,
  page: page_kind,
  list: list_kind,
  label: label_kind,
  field: field_kind,
  view: view_kind,
};

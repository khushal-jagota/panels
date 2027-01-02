/** What stands in a field of a page. Links go in and out one by one, all else as one value. */
import { isDeepStrictEqual } from 'node:util';
import type { ReadSql } from '../../core/database/contracts.ts';
import type { Value } from '../../shared/notebook.ts';
import { choice_with_words } from '../../shared/field_types.ts';
import type { ThingAddress } from '../../shared/thing_address.ts';
import type { Line } from '../../things/index.ts';
import { field_with_id, fields_with_ids, type KnownField } from '../data/fields.ts';
import { add_link, links_from_page, links_to_page, take_link_out } from '../data/links.ts';
import { merged_pages, page_with_id, with_old_ids } from '../data/pages.ts';
import { same_address, standing_in } from '../data/standing.ts';
import * as values from '../data/values.ts';
import * as form from '../logic/forms.ts';
import { back_side_id, only_list } from './back_sides.ts';
import { about_all, refuse, Stop, type Writing } from './contracts.ts';
import { note_value } from './days.ts';

const field_of_value = (sql: ReadSql, id: string): KnownField =>
  field_with_id(sql, id) ?? refuse('This field is gone.');
const page = (id: string) => ({ kind: 'page', id });
const list = (id: string) => ({ kind: 'list', id });

/** `name` is `value:<field>`. The line of one link has more after that. */
export function change_value(writing: Writing, page_id: string, name: string): Line[] {
  const { tx, change } = writing;
  const field = field_of_value(tx, name.split('/')[0]!);
  if (change.way_back?.is === 'restore' && (field.type.is === 'mail' || field.type.is === 'phone'))
    refuse('An older version does not bring an address back.');
  return put_value(writing, page_id, field.id, form.value(change.saw), form.value(change.wants));
}

/** Writes what differs between `saw` and `wants`. All that came since then stays. */
export function put_value(
  writing: Writing,
  page_id: string,
  field_id: string,
  saw: Value | null,
  wants: Value | null,
): Line[] {
  const { tx } = writing;
  const field = field_of_value(tx, field_id);
  const own = (value: Value | null) => (value?.is === 'links' ? null : value);
  const [old_links, new_links] = [links_in(saw), links_in(wants)];
  // What goes out comes before what comes in, because an undo starts with the last line.
  const lines = take_links_out(writing, page_id, field, without(old_links, new_links));
  const before = values.value_at(tx, page_id, field_id);
  const after = ready_value(writing, field, own(wants));
  const changed = (): never => {
    const now = standing_in(tx, field, [page_id], merged_pages(tx)).get(page_id);
    throw new Stop({ is: 'changed_since', now: now?.value ?? null });
  };
  if (!isDeepStrictEqual(own(saw), own(wants)) && !isDeepStrictEqual(before, after)) {
    if (!isDeepStrictEqual(before, own(saw))) changed();
    write_value(writing, page_id, field, after);
    lines.push({
      change: writing.change.number,
      what: 'changed',
      about: about_all(
        page(page_id),
        `value:${field_id}`,
        field.list_id ? [list(field.list_id)] : [],
      ),
      before,
      after,
    });
  }
  lines.push(...put_links_in(writing, page_id, field, without(new_links, old_links)));
  // Words and links cannot both stand there, so one of the two came from somebody else.
  const links = standing_in(tx, field, [page_id], merged_pages(tx)).get(page_id)?.value.is;
  if (lines.length && links === 'links' && values.value_at(tx, page_id, field_id)) changed();
  return lines;
}

/**
 * Words that name a choice become that choice, so they follow it to a new name. An undo can bring a
 * deleted choice back to a page. It is empty until somebody brings the choice back too.
 */
function ready_value({ change }: Writing, field: KnownField, value: Value | null): Value | null {
  if (value && field.type.is === 'link_back') refuse('Only a page can stand here.');
  if (value && field.type.is === 'linked_date' && !change.way_back)
    refuse('This date comes from what stands in another field.');
  if (field.type.is !== 'choice') return value;
  if (value?.is === 'written') {
    const choice = choice_with_words(field.choices, value.words);
    return choice ? { is: 'choice', choice_id: choice.id } : value;
  }
  if (value?.is === 'choice' && !change.way_back) {
    if (!field.choices.some(({ id }) => id === value.choice_id)) refuse('This choice is gone.');
  }
  return value;
}
function write_value(
  writing: Writing,
  page_id: string,
  field: KnownField,
  value: Value | null,
): void {
  const { tx, act, change, now } = writing;
  const back = change.way_back?.is === 'undo' ? change.way_back.act : null;
  if (back !== null) values.forget_reached(tx, page_id, field.id, back);
  let since = now;
  if (value?.is === 'choice') {
    const reached = values
      .reached_choices(tx, [page_id])
      .find((one) => one.field_id === field.id && one.choice_id === value.choice_id);
    if (back !== null && reached) since = reached.at;
    else values.note_reached(tx, page_id, field.id, value.choice_id, act.id, now);
  }
  values.save_value(tx, page_id, field, value, since);
  note_value(writing, field, page_id);
}

// ---- Links ---------------------------------------------------------------------------------------

const links_in = (value: Value | null): readonly ThingAddress[] =>
  value?.is === 'links' ? value.to : [];
const without = (
  links: readonly ThingAddress[],
  others: readonly ThingAddress[],
): readonly ThingAddress[] =>
  links.filter((link) => !others.some((other) => same_address(link, other)));

/** The field that holds the links: this one, or the one of which it is the other side. */
function holder(tx: ReadSql, field: KnownField) {
  const is_back = field.type.is === 'link_back';
  return { is_back, stored: is_back ? field_of_value(tx, field.type.field_id) : field };
}
function ends(
  page_id: string,
  link: ThingAddress,
  is_back: boolean,
): { readonly from: string; readonly to: ThingAddress } {
  if (!is_back) return { from: page_id, to: link };
  if (link.kind !== 'page') refuse('Only a page can stand here.');
  return { from: link.id, to: { kind: 'page', id: page_id, part: null } };
}
/** One line for each link, so that each one can go back alone. */
function line_of_link(
  { change }: Writing,
  stored: KnownField,
  from: string,
  to: ThingAddress,
  came: boolean,
): Line {
  const other_list = only_list(stored.type);
  const link = { is: 'links', to: [to] } as const;
  const name = [`value:${stored.id}`, to.kind, to.id, ...(to.part === null ? [] : [to.part])];
  return {
    change: change.number,
    what: 'changed',
    about: about_all(page(from), name.join('/'), [
      ...(other_list && to.kind === 'page' ? [page(to.id), list(other_list)] : []),
      ...(stored.list_id ? [list(stored.list_id)] : []),
    ]),
    before: came ? null : link,
    after: came ? link : null,
  };
}
function take_links_out(
  writing: Writing,
  page_id: string,
  field: KnownField,
  links: readonly ThingAddress[],
): Line[] {
  if (!links.length) return [];
  const { tx } = writing;
  const { is_back, stored } = holder(tx, field);
  return links.flatMap((link) => {
    const { from, to } = ends(page_id, link, is_back);
    // The link can stand under the old id of a page that became one with this one.
    const froms = is_back ? with_old_ids(tx, [from]) : [from];
    const tos = to.kind === 'page' ? with_old_ids(tx, [to.id]) : [to.id];
    return froms.flatMap((old) =>
      tos.flatMap((id) =>
        take_link_out(tx, stored.id, old, { ...to, id })
          ? [line_of_link(writing, stored, old, { ...to, id }, false)]
          : [],
      ),
    );
  });
}
function put_links_in(
  writing: Writing,
  page_id: string,
  field: KnownField,
  links: readonly ThingAddress[],
): Line[] {
  if (!links.length) return [];
  const { tx, change, now } = writing;
  const { is_back, stored } = holder(tx, field);
  return links.flatMap((link) => {
    const { from, to } = ends(page_id, link, is_back);
    if (!change.way_back) require_link(tx, stored, from, to);
    return add_link(tx, stored.id, from, to, now)
      ? [line_of_link(writing, stored, from, to, true)]
      : [];
  });
}
function require_link(sql: ReadSql, { type }: KnownField, from: string, to: ThingAddress): void {
  if (type.is !== 'link') refuse('This field takes no links.');
  const kind = only_list(type) === null ? only_kind(type) : 'page';
  if (kind !== null && to.kind !== kind) refuse(`This field takes only a ${kind}.`);
  for (const id of to.kind === 'page' ? [from, to.id] : [from])
    if (!page_with_id(sql, id)) refuse('This page is gone.');
}
const only_kind = (type: KnownField['type']): string | null =>
  type.is === 'link' && type.only?.is === 'kind' ? type.only.kind : null;

/**
 * For a field that now links: words that are the name of one page become a link to it. The words of
 * two pages with one name stay words.
 */
export function links_from_words(
  writing: Writing,
  field: KnownField,
  pages: readonly { readonly page_id: string; readonly name: string }[],
): Line[] {
  const named = Map.groupBy(pages, ({ name }) => name.trim().toLowerCase());
  return values.values_of_field(writing.tx, field.id, null).flatMap(({ page_id, value }) => {
    if (value.is !== 'written') return [];
    const [found, second] = named.get(value.words.trim().toLowerCase()) ?? [];
    if (!found || second) return [];
    const to = [{ kind: 'page', id: found.page_id, part: null }];
    return put_value(writing, page_id, field.id, value, { is: 'links', to });
  });
}

/** All that stands on one page under its own id, also in fields that are deleted. */
export function values_of_page(tx: ReadSql, page_id: string): Record<string, Value> {
  const found: Record<string, Value> = Object.fromEntries(
    values.values_of_pages(tx, [page_id]).map(({ field_id, value }) => [field_id, value]),
  );
  const add = (field_id: string, to: ThingAddress): void => {
    found[field_id] = { is: 'links', to: [...links_in(found[field_id] ?? null), to] };
  };
  for (const { field_id, to } of links_from_page(tx, page_id)) add(field_id, to);
  const to_it = links_to_page(tx, page_id);
  const fields = fields_with_ids(tx, [...new Set(to_it.map(({ field_id }) => field_id))]);
  for (const link of to_it) {
    const list_id = only_list(fields.find(({ id }) => id === link.field_id)!.type);
    if (list_id !== null)
      add(back_side_id(link.field_id, list_id), { kind: 'page', id: link.page_id, part: null });
  }
  return found;
}

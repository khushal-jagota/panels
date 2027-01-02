/** The questions about pages, from a window and from other parts of the home. */
import type { ReadSql } from '../core/database/contracts.ts';
import type {
  Overview,
  PagesAnswer,
  PagesQuestion,
  PageValue,
  ReadPage,
  TreeAnswer,
  TreeQuestion,
} from '../shared/notebook.ts';
import { meaning_of } from '../shared/field_types.ts';
import type { Viewer } from '../things/index.ts';
import type { MessageLink, Notebook, PageWithAddress } from './contracts.ts';
import { all_facts, link_fields, shown_field, type KnownField } from './data/fields.ts';
import { all_labels } from './data/labels.ts';
import * as pages from './data/pages.ts';
import { links_of_field, links_to_pages } from './data/links.ts';
import { lists_of_pages, row_order } from './data/lists.ts';
import { many_pages, standing_in, type Standing } from './data/standing.ts';
import { contact_key, reached_choices, values_with_key } from './data/values.ts';
import { read_labels, read_lists } from './lists.ts';
import { asking, facts_with_given, handed_in, type Asking } from './handed_in.ts';
import { read_marked_days } from './marked_days.ts';
import { read_rows } from './rows.ts';

/** `2027-01-12T10:42:00Z`. */
const instant = (seconds: number): string =>
  new Date(seconds * 1000).toISOString().replace('.000Z', 'Z');

export function read_overview({ reading: { sql }, parts }: Asking): Overview {
  const facts = facts_with_given(sql, parts);
  return {
    labels: read_labels(sql, facts),
    lists: read_lists(sql, () => true, facts).lists,
    facts: facts.map(shown_field),
  };
}
export function read_tree(sql: ReadSql, { open, down_to }: TreeQuestion): TreeAnswer {
  const stays = pages.pages_that_stay(sql, down_to === null ? open : [...open, down_to]);
  const shown = new Set(open.map(stays));
  const last = down_to === null ? null : pages.page_with_id(sql, stays(down_to));
  if (last) for (const { page_id } of pages.pages_above(sql, last)) shown.add(page_id);
  const labels = new Set(all_labels(sql).map(({ id }) => id));
  return {
    pages: pages.pages_in_tree(sql, [...shown]).map((page) => ({
      id: page.page_id,
      name: page.name,
      label_id: known(labels, page.label_id),
      parent_id: page.parent_id,
      order: page.place,
      has_pages_inside: page.has_pages_inside,
    })),
  };
}
/** Somebody can delete a label. Its pages then have none. */
const known = (labels: ReadonlySet<string>, id: string | null): string | null =>
  id !== null && labels.has(id) ? id : null;

/** Without `asking`, the values of other parts are left out. */
export function read_pages(
  sql: ReadSql,
  { page_ids }: PagesQuestion,
  asking: Asking | null,
): PagesAnswer {
  const stays = pages.pages_that_stay(sql, page_ids);
  const ids = [...new Set(page_ids.map(stays))];
  const merged = pages.merged_pages(sql);
  const facts = asking ? facts_with_given(sql, asking.parts) : all_facts(sql);
  const stands_in = lists_of(sql, ids, merged);
  const named = new Set([...stands_in.values()].flat().map(({ list_id }) => list_id));
  const { lists, fields: own } = read_lists(sql, (id) => named.has(id), facts);
  const fields = [...facts, ...own.filter(({ deleted }) => !deleted)];
  const standing = new Map(
    fields.map((field) => [field.id, standing_in(sql, field, ids, merged)] as const),
  );
  const from_others = new Map(
    fields.flatMap((field) => {
      const handed =
        asking &&
        handed_in(asking, field, many_pages(ids), (id) => {
          const values = standing.get(id);
          return values ? ids.map((page_id) => values.get(page_id)?.value) : null;
        });
      return handed ? [[field.id, handed.values] as const] : [];
    }),
  );
  const place = new Map(ids.map((id, at) => [id, at]));
  const labels = new Map(all_labels(sql).map((label) => [label.id, label]));
  const reached = Map.groupBy(
    reached_choices(sql, ids),
    ({ page_id, field_id }) => `${page_id} ${field_id}`,
  );
  const found = new Map<string, ReadPage>();
  for (const page of pages.pages_with_ids(sql, ids)) {
    const in_lists = stands_in.get(page.page_id) ?? [];
    const read: Record<string, PageValue> = {};
    for (const field of fields) {
      // The values of a list stay when a page goes out of it. They come back with the page.
      if (field.list_id && !in_lists.some(({ list_id }) => list_id === field.list_id)) continue;
      const handed = from_others.get(field.id);
      if (handed) {
        const value = handed[place.get(page.page_id)!];
        if (value) read[field.id] = { ...value, since: null };
        continue;
      }
      const saved = standing.get(field.id)!.get(page.page_id);
      const days = reached.get(`${page.page_id} ${field.id}`) ?? [];
      const value = saved && read_value(field, saved, days);
      if (value) read[field.id] = value;
    }
    const label = page.label_id === null ? undefined : labels.get(page.label_id);
    const first = (label?.facts ?? []).filter((id) => facts.some((field) => field.id === id));
    const filled = facts.map(({ id }) => id).filter((id) => read[id]);
    found.set(page.page_id, {
      id: page.page_id,
      name: page.name,
      label_id: label?.id ?? null,
      made_at: instant(page.made_at),
      order: page.place,
      inside: pages.pages_above(sql, page).map(({ page_id, name }) => ({ id: page_id, name })),
      facts: [...new Set([...first, ...filled])],
      in_lists,
      values: read,
      in_bin: false,
    });
  }
  const answer = page_ids.map((id) => found.get(stays(id)) ?? null);
  const shown = new Set(answer.flatMap((page) => page?.facts ?? []));
  return {
    pages: answer,
    fields: fields.filter(({ id, list_id }) => list_id !== null || shown.has(id)).map(shown_field),
    lists,
  };
}
/** By page. One that became one with another gives its places to that one. */
function lists_of(
  sql: ReadSql,
  ids: readonly string[],
  merged: ReadonlyMap<string, string>,
): Map<string, ReadPage['in_lists']> {
  const found = new Map<string, ReadPage['in_lists'][number][]>();
  const rows = lists_of_pages(sql, pages.with_old_ids(sql, ids));
  // The own place of a page comes first, so it is the one that counts.
  for (const own of [true, false])
    for (const { page_id, list_id, order } of rows) {
      if (own === merged.has(page_id)) continue;
      const page = merged.get(page_id) ?? page_id;
      const places = found.get(page) ?? [];
      if (!places.some((one) => one.list_id === list_id))
        found.set(page, [...places, { list_id, order }]);
    }
  return found;
}
function read_value(
  { type, choices }: KnownField,
  { value, since }: Standing,
  reached: readonly { readonly choice_id: string; readonly at: number }[],
): PageValue | null {
  const means = meaning_of(type, choices, value);
  if (!means) return null;
  const answer = { means, value, since: instant(since) };
  if (type.is !== 'choice') return answer;
  const days = new Map(reached.map(({ choice_id, at }) => [choice_id, at]));
  // Words that a new type turned into a choice stand there since somebody wrote them.
  if (means.is === 'choice' && !days.has(means.choice_id)) days.set(means.choice_id, since);
  const there = choices.filter(({ id }) => days.has(id));
  return {
    ...answer,
    reached: Object.fromEntries(there.map(({ id }) => [id, instant(days.get(id)!)])),
  };
}

/** What other parts call. */
export const notebook: Notebook = {
  read: (sql, _viewer: Viewer, page_ids) => read_pages(sql, { page_ids }, null).pages,
  rows: (sql, viewer, question, parts) => read_rows(asking(sql, viewer, parts), question),
  marked_days: (sql, _viewer, page_ids) => read_marked_days(sql, page_ids),
  pages_with(sql, _viewer, contact_address) {
    const key = contact_key(contact_address);
    if (key === null) return [];
    const rows = values_with_key(sql, key);
    const stays = pages.pages_that_stay(
      sql,
      rows.map(({ page_id }) => page_id),
    );
    const found = new Map<string, PageWithAddress>();
    for (const { page_id, field_id } of rows) {
      const page = stays(page_id);
      found.set(`${page} ${field_id}`, { page_id: page, field_id, in_bin: false });
    }
    return [...found.values()];
  },
  message_links(sql, _viewer, side, page_ids) {
    const merged = pages.merged_pages(sql);
    const stays = (id: string): string => merged.get(id) ?? id;
    const ids = pages.with_old_ids(sql, page_ids.map(stays));
    return link_fields(sql).flatMap(({ id, list_id, type }) => {
      const links =
        side === 'to'
          ? links_to_pages(sql, id, ids, list_id)
          : links_of_field(sql, id, ids).filter(
              ({ page_id, to }) => to.kind === 'page' && stands_in_list(sql, list_id, page_id),
            );
      return links.map((link): MessageLink => ({
        from: stays(link.page_id),
        to: stays(link.to.id),
        field_id: id,
        brings_messages: type.brings_messages || null,
      }));
    });
  },
};
/** The link of a page that somebody took out of the list does not show there. */
const stands_in_list = (sql: ReadSql, list_id: string | null, page_id: string): boolean =>
  list_id === null || row_order(sql, list_id, page_id) !== null;

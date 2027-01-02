/** The questions about pages and labels, from a window and from other parts of the home. */
import type { ReadSql } from '../core/database/contracts.ts';
import type {
  Field,
  Label,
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
import type { Notebook, PageWithAddress } from './contracts.ts';
import { all_facts, shown_field, type KnownField } from './data/fields.ts';
import { all_labels } from './data/labels.ts';
import * as pages from './data/pages.ts';
import { contact_key, reached_choices, values_of_pages, values_with_key } from './data/values.ts';

/** `2027-01-12T10:42:00Z`. */
const instant = (seconds: number): string =>
  new Date(seconds * 1000).toISOString().replace('.000Z', 'Z');

export function read_overview(sql: ReadSql): Overview {
  return {
    labels: all_labels(sql).map((label): Label => ({ ...label, columns: [] })),
    lists: [],
    facts: all_facts(sql).map(shown_field),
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

export function read_pages(sql: ReadSql, { page_ids }: PagesQuestion): PagesAnswer {
  const facts = all_facts(sql);
  const answer = read_with_facts(sql, page_ids, facts);
  const named = new Set(answer.flatMap((page) => page?.facts ?? []));
  const fields: Field[] = facts.filter(({ id }) => named.has(id)).map(shown_field);
  return { pages: answer, fields, lists: [] };
}
function read_with_facts(
  sql: ReadSql,
  page_ids: readonly string[],
  facts: readonly KnownField[],
): (ReadPage | null)[] {
  const stays = pages.pages_that_stay(sql, page_ids);
  const ids = [...new Set(page_ids.map(stays))];
  const labels = new Map(all_labels(sql).map((label) => [label.id, label]));
  const values = Map.groupBy(values_of_pages(sql, ids), ({ page_id }) => page_id);
  const reached = Map.groupBy(
    reached_choices(sql, ids),
    ({ page_id, field_id }) => `${page_id} ${field_id}`,
  );
  const found = new Map<string, ReadPage>();
  for (const page of pages.pages_with_ids(sql, ids)) {
    const own = new Map((values.get(page.page_id) ?? []).map((one) => [one.field_id, one]));
    const read: Record<string, PageValue> = {};
    for (const field of facts) {
      const saved = own.get(field.id);
      const means = saved && meaning_of(field.type, field.choices, saved.value);
      if (!saved || !means) continue;
      const days = new Map(
        (reached.get(`${page.page_id} ${field.id}`) ?? []).map((one) => [one.choice_id, one.at]),
      );
      // Words that a new type turned into a choice stand there since somebody wrote them.
      if (means.is === 'choice' && !days.has(means.choice_id))
        days.set(means.choice_id, saved.since);
      const choices = field.choices.filter(({ id }) => days.has(id));
      read[field.id] = {
        means,
        value: saved.value,
        since: instant(saved.since),
        ...(field.type.is === 'choice'
          ? { reached: Object.fromEntries(choices.map(({ id }) => [id, instant(days.get(id)!)])) }
          : {}),
      };
    }
    const label = page.label_id === null ? undefined : labels.get(page.label_id);
    const first = (label?.facts ?? []).filter((id) => facts.some((field) => field.id === id));
    found.set(page.page_id, {
      id: page.page_id,
      name: page.name,
      label_id: label?.id ?? null,
      made_at: instant(page.made_at),
      order: page.place,
      inside: pages.pages_above(sql, page).map(({ page_id, name }) => ({ id: page_id, name })),
      facts: [...new Set([...first, ...facts.map(({ id }) => id).filter((id) => read[id])])],
      in_lists: [],
      values: read,
      in_bin: false,
    });
  }
  return page_ids.map((id) => found.get(stays(id)) ?? null);
}

/** What stands so far of what other parts call. */
export const notebook: Pick<Notebook, 'read' | 'pages_with'> = {
  read: (sql, _viewer: Viewer, page_ids) => read_with_facts(sql, page_ids, all_facts(sql)),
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
};

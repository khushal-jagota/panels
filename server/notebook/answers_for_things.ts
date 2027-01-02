/**
 * What Things will ask of a page or a list: what an agent reads, a preview, the words for the search,
 * and the bin. "Build links, search and the bin" connects it. The text of a page comes from its own module.
 */
import type { ReadSql } from '../core/database/contracts.ts';
import type { Field, Meaning, ReadPage } from '../shared/notebook.ts';
import { same_form } from '../shared/contact_addresses.ts';
import type { NotebookParts, ThingAnswers } from './contracts.ts';
import { take_page_away } from './changes/pages.ts';
import { all_labels } from './data/labels.ts';
import { all_facts, drop_field, fields_of_lists } from './data/fields.ts';
import { drop_links_of_field } from './data/links.ts';
import { drop_list, drop_columns_of_field, pages_of } from './data/lists.ts';
import { drop_values_of_field } from './data/values.ts';
import { renew_back_side } from './changes/back_sides.ts';
import { asking, type Asking } from './handed_in.ts';
import { read_lists } from './lists.ts';
import { pages_inside, pages_with_ids } from './data/pages.ts';
import { read_pages } from './reads.ts';

function said(means: Meaning, field: Field): string {
  switch (means.is) {
    case 'text':
      return means.text;
    case 'number':
      return field.type.is === 'money'
        ? `${means.number} ${field.type.currency}`
        : String(means.number);
    case 'day':
      return means.day;
    case 'moment':
      return means.at;
    case 'choice':
      return field.choices.find(({ id }) => id === means.choice_id)?.name ?? '';
    case 'checked':
      return 'Yes';
    case 'links':
      return '';
    case 'does_not_fit':
      return means.words;
  }
}
interface Said {
  readonly page: ReadPage;
  readonly label: string | null;
  readonly facts: readonly { readonly field: Field; readonly words: string }[];
}
/**
 * Without links, because Things says where they lead. The fields of its lists come after the facts.
 */
function pages_in_words(
  sql: ReadSql,
  ids: readonly string[],
  asking: Asking | null,
): Map<string, Said> {
  const { pages, fields } = read_pages(sql, { page_ids: ids }, asking);
  const labels = new Map(all_labels(sql).map(({ id, name }) => [id, name]));
  const answers = new Map<string, Said>();
  ids.forEach((id, at) => {
    const page = pages[at];
    if (!page) return;
    const facts = fields.flatMap((field) => {
      const value = page.values[field.id];
      return value && value.means.is !== 'links'
        ? [{ field, words: said(value.means, field) }]
        : [];
    });
    answers.set(id, { page, label: labels.get(page.label_id ?? '') ?? null, facts });
  });
  return answers;
}
const each = <T>(found: ReadonlyMap<string, Said>, answer: (one: Said) => T): Map<string, T> =>
  new Map([...found].map(([id, one]) => [id, answer(one)]));

/** What an agent reads and a preview also have the values of other parts. */
export const page_answers = (parts: NotebookParts): ThingAnswers => ({
  read: (sql, viewer, ids) =>
    each(pages_in_words(sql, ids, asking(sql, viewer, parts)), ({ page, label, facts }) =>
      [
        `# ${page.name || 'Untitled'}`,
        ...(label === null ? [] : [`Label: ${label}`]),
        ...(page.inside.length
          ? [`Inside: ${page.inside.map(({ name }) => name || 'Untitled').join(' / ')}`]
          : []),
        ...facts.map(({ field, words }) => `${field.name}: ${words}`),
      ].join('\n'),
    ),
  preview: (sql, viewer, ids) =>
    each(pages_in_words(sql, ids, asking(sql, viewer, parts)), ({ page, facts }) => ({
      name: page.name || 'Untitled',
      lines: facts.map(({ field, words }) => ({ name: field.name, words })),
    })),
  words: (sql, ids) =>
    each(pages_in_words(sql, ids, null), ({ page, facts }) => {
      const contact = facts.filter(({ field: { type } }) => ['mail', 'phone'].includes(type.is));
      return {
        name: page.name,
        other_names: contact.map(({ words }) => words),
        digits: contact.flatMap(({ words }) => {
          const form = same_form(words);
          return 'digits' in form ? [form.digits] : [];
        }),
        text: facts.filter((fact) => !contact.includes(fact)).map(({ words }) => words),
      };
    }),
  goes_with: (sql, ids) => pages_inside(sql, ids).map((id) => ({ kind: 'page', id })),
  forget(tx, ids) {
    // A page goes after the pages that stand in it.
    for (let left = pages_with_ids(tx, ids); left.length;) {
      const parents = new Set(left.map(({ parent_id }) => parent_id));
      const now = left.filter(({ page_id }) => !parents.has(page_id));
      for (const { page_id } of now) take_page_away(tx, page_id);
      left = left.filter(({ page_id }) => parents.has(page_id));
    }
  },
});

/** An agent asks for the rows with `rows`, because a list can be very long. */
export const list_answers: ThingAnswers = {
  read: (sql, _viewer, ids) =>
    each_list(sql, ids, ({ name, pages, fields }) =>
      [
        `# ${name}`,
        `Pages: ${pages}`,
        ...fields.map((field) => {
          const choices = field.choices.map((choice) => choice.name).join(', ');
          return `Field: ${field.name} (${field.type.is}${choices && `: ${choices}`})`;
        }),
      ].join('\n'),
    ),
  preview: (sql, _viewer, ids) =>
    each_list(sql, ids, ({ name, pages }) => ({
      name,
      lines: [{ name: 'Pages', words: String(pages) }],
    })),
  words: (sql, ids) =>
    each_list(sql, ids, ({ name }) => ({ name, other_names: [], digits: [], text: [] })),
  // Its pages stay.
  goes_with: () => [],
  forget(tx, ids) {
    for (const field of fields_of_lists(tx, ids)) {
      if (field.type.is !== 'link_back') renew_back_side(tx, field, null);
      drop_columns_of_field(tx, field.id);
      drop_values_of_field(tx, field.id);
      drop_links_of_field(tx, field.id);
      drop_field(tx, field.id);
    }
    for (const id of ids) drop_list(tx, id);
  },
};
interface ListInWords {
  readonly name: string;
  readonly pages: number;
  readonly fields: readonly Field[];
}
function each_list<T>(
  sql: ReadSql,
  ids: readonly string[],
  answer: (one: ListInWords) => T,
): Map<string, T> {
  const facts = all_facts(sql);
  const { lists, fields } = read_lists(sql, (id) => ids.includes(id), facts);
  const by_id = new Map([...facts, ...fields].map((field) => [field.id, field]));
  return new Map(
    lists.map(({ id, name, columns }) => [
      id,
      answer({
        name: name || 'Untitled list',
        pages: pages_of(sql, { kind: 'list', id }).length,
        fields: columns.map(({ field_id }) => by_id.get(field_id)!),
      }),
    ]),
  );
}

/**
 * What Things will ask of a page: what an agent reads, a preview, the words for the search, and the
 * bin. "Build links, search and the bin" connects it. The text of a page comes from its own module.
 */
import type { ReadSql } from '../core/database/contracts.ts';
import type { Field, Meaning, ReadPage } from '../shared/notebook.ts';
import { same_form } from '../shared/contact_addresses.ts';
import type { ThingAnswers } from './contracts.ts';
import { take_page_away } from './changes/pages.ts';
import { all_labels } from './data/labels.ts';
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
function pages_in_words(sql: ReadSql, ids: readonly string[]): Map<string, Said> {
  const { pages, fields } = read_pages(sql, { page_ids: ids });
  const labels = new Map(all_labels(sql).map(({ id, name }) => [id, name]));
  const answers = new Map<string, Said>();
  ids.forEach((id, at) => {
    const page = pages[at];
    if (!page) return;
    const facts = fields.flatMap((field) => {
      const value = page.values[field.id];
      return value ? [{ field, words: said(value.means, field) }] : [];
    });
    answers.set(id, { page, label: labels.get(page.label_id ?? '') ?? null, facts });
  });
  return answers;
}
const each = <T>(found: ReadonlyMap<string, Said>, answer: (one: Said) => T): Map<string, T> =>
  new Map([...found].map(([id, one]) => [id, answer(one)]));

export const page_answers: ThingAnswers = {
  read: (sql, _viewer, ids) =>
    each(pages_in_words(sql, ids), ({ page, label, facts }) =>
      [
        `# ${page.name || 'Untitled'}`,
        ...(label === null ? [] : [`Label: ${label}`]),
        ...(page.inside.length
          ? [`Inside: ${page.inside.map(({ name }) => name || 'Untitled').join(' / ')}`]
          : []),
        ...facts.map(({ field, words }) => `${field.name}: ${words}`),
      ].join('\n'),
    ),
  preview: (sql, _viewer, ids) =>
    each(pages_in_words(sql, ids), ({ page, facts }) => ({
      name: page.name || 'Untitled',
      lines: facts.map(({ field, words }) => ({ name: field.name, words })),
    })),
  words: (sql, ids) =>
    each(pages_in_words(sql, ids), ({ page, facts }) => {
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
};

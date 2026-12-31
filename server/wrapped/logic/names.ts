/** The names of Managers and Projects. The app shows them, and a shared picture shows other words. */
import type { MonthFacts } from '../contracts.ts';
import { is_usual } from './wording.ts';

export interface HomeName {
  readonly text: string;
  /** What a shared picture says in its place. */
  readonly shared: string;
}
export interface PrivateName extends HomeName {
  /** False for a name that is also a plain word, such as “Design”. */
  readonly in_any_case: boolean;
}

const words_of = (name: string): string[] => name.match(/[\p{L}\p{N}\p{M}]+/gu) ?? [];
/** Words that a list of usual words of a title leaves out. */
const SMALL = new Set(
  'the and for of in on at to by my our new old app web all one two'.split(' '),
);
const is_plain = (word: string) =>
  word.length < 2 || !/\p{L}/u.test(word) || SMALL.has(word.toLowerCase()) || is_usual(word);

/** Only somebody who knows the language can say if a word of a name is also a plain word. So the judge gets these. */
export const words_to_judge = (names: readonly HomeName[]): string[] => [
  ...new Set(names.flatMap(({ text }) => words_of(text)).filter((word) => !is_plain(word))),
];

/** Each name, and each word of a name that nobody called harmless. */
export function private_names(
  names: readonly HomeName[],
  harmless: ReadonlySet<string>,
): PrivateName[] {
  const says_nothing = (word: string) => is_plain(word) || harmless.has(word);
  return names
    .flatMap(({ text, shared }) => {
      const words = words_of(text);
      const [first] = words;
      const all = { text, shared, in_any_case: words.length > 1 || !first || !says_nothing(first) };
      const parts = words.length > 1 ? words.filter((word) => !says_nothing(word)) : [];
      // People also say “Garden Club” for “The Garden Club”.
      const core = words.slice(SMALL.has(first?.toLowerCase() ?? '') ? 1 : 0);
      if (core.length > 1 && core.length < words.length) parts.push(core.join(' '));
      return [all, ...parts.map((part) => ({ text: part, shared, in_any_case: true }))];
    })
    .filter(({ text }) => /[^\p{N}\s]/u.test(text))
    .sort((a, b) => b.text.length - a.text.length);
}

/** These scripts put no space between two words. */
const NO_SPACES =
  /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\p{Script=Thai}]/u;
/** Finds “Acme Bakery” also in “acme-bakery” and “AcmeBakery”. */
export function name_pattern({ text, in_any_case }: PrivateName): RegExp {
  const words = words_of(text);
  const found = words.length
    ? words.join('[^\\p{L}\\p{N}]*')
    : text.trim().replace(/[\\^$.*+?()[\]{}|/]/g, '\\$&');
  const edges = words.length > 0 && !NO_SPACES.test(text);
  return new RegExp(
    edges ? `(?<![\\p{L}\\p{N}])${found}(?![\\p{L}\\p{N}])` : found,
    in_any_case ? 'giu' : 'gu',
  );
}

/** The text for an agent that writes: other words stand for each name. A value such as `{fact.project}` stays. */
export function without_names(
  text: string,
  { facts, private_names: names }: Pick<MonthFacts, 'facts' | 'private_names'>,
): string {
  const values = new Set(
    facts.flatMap(({ id, values }) => Object.keys(values).map((key) => `{${id}.${key}}`)),
  );
  // A mark first, because the words for one name can hold another name.
  const marked = (part: string) =>
    names.reduce((left, name, i) => left.replace(name_pattern(name), `\u{e000}${i}\u{e001}`), part);
  // A title can hold braces too, so only the values that exist stay.
  return text
    .split(/(\{[a-z_]+\.[a-z_0-9]+\})/)
    .map((part) => (values.has(part) ? part : marked(part)))
    .join('')
    .replace(/\u{e000}(\d+)\u{e001}/gu, (_, i) => names[Number(i)]!.shared);
}

/**
 * A lesson or a taste page speaks for the User, so each new remark in one has the User's exact words
 * from the note that the agent files.
 */
import { existsSync, readFileSync, rmSync } from 'node:fs';
import { atomic_write_json } from '../../environments/updates/attempts.ts';
import { one_line, TIMELINE, with_marks_again } from './page_parts.ts';
import { above_timeline, IS_JOINED, type LearnedPages } from './pages.ts';

type Pages = ReadonlyMap<string, string>;
export type AllowedChange =
  /** New remarks from the words of the User in this one note. */
  | { readonly kind: 'filing'; readonly note: string; readonly own_words: readonly string[] }
  /** The same remarks in fewer pages. */
  | { readonly kind: 'join' }
  /** Lines that name another page. */
  | { readonly kind: 'links' };

/** What a model writes in another way, although the words are the same. */
const plain = (text: string) =>
  one_line(
    with_marks_again(text).replace(/[“”„]/g, '"').replace(/[‘’]/g, "'").replaceAll('\\"', '"'),
  );
/** GBrain adds such a block to a page by itself, at any time, when another page names it. */
const BLOCK_OF_GBRAIN =
  /(?:^## \w+\s+)?<!--- gbrain:([\w-]+):begin -->[\s\S]*?<!--- gbrain:\1:end -->\s*/gm;
const without_blocks = (page: string) => page.replace(BLOCK_OF_GBRAIN, '');
const text_of = (pages: Pages): Pages =>
  new Map([...pages].map(([slug, page]) => [slug, without_blocks(page)]));
/** Each point of a list and each paragraph below the line, in one line. */
function entries(page: string): string[] {
  const below = page.split(TIMELINE).slice(1).join('\n');
  return below
    .split(/\n\s*\n|\n(?=[-*#] ?)/)
    .map(one_line)
    .filter(Boolean);
}
const REMARK =
  /^- \*\*[^*]+\*\* \| \[\[([^\]]+)\]\](?: \([^)]*\))? [—–-]+ (?:removed[^"“]*)?["“](.+)["”] \[Source: User\b[^\]]*\]\.?$/i;
const SPEAKS_FOR_THE_USER = /source:\s*(the )?user|^[-*] \*\*[^*]+\*\* \| \[\[sources\/notes\//i;
const SHORT_HEADING = /^#+( \S+){1,3}$/;
/** The text of a link is the title of its page, and a title can be long. */
const LINK = /\[\[[^\]\s]+\]\]|\[.+?\]\(\S+\)/g;
/** GBrain's format for a back-link has the date, "Referenced in", the link and a brief context. */
export const WORDS_AROUND_A_LINK = 8;
function is_link_line(entry: string): boolean {
  const around = entry.replace(/^[-*] /, '').replace(/^\*\*[\d-]+\*\*/, '');
  const words = around.replace(LINK, ' ').match(/\S*[\p{L}\p{N}]\S*/gu) ?? [];
  return around.search(LINK) >= 0 && words.length <= WORDS_AROUND_A_LINK;
}
const remarks_of = (page = '') => entries(page).filter((one) => SPEAKS_FOR_THE_USER.test(one));
function read_remark(entry: string): { note: string; words: string } | null {
  const [, note, words] = REMARK.exec(entry) ?? [];
  return note && words ? { note, words: plain(words) } : null;
}
/** The remarks with the User's words, the newest first, and all that an agent wrote around them. */
export function remarks_and_summary(content: string): { remarks: string; summary: string } {
  const page = without_blocks(content);
  const below = entries(page);
  const remarks = below.filter((one) => read_remark(one));
  const others = below.filter((one) => !remarks.includes(one));
  return {
    remarks: remarks.sort().reverse().join('\n'),
    summary: [page.split(TIMELINE)[0]!.trim(), ...others].join('\n'),
  };
}
/** What an agent reads first. GBrain writes the other fields at the top itself. */
const point_of = (page: string) =>
  one_line([...(page.match(/^(type|title):.*$/gm) ?? []), above_timeline(page)].join('\n'));

/** These have no space between words. */
const JOINED_WORDS =
  /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}\p{Script=Lao}\p{Script=Khmer}\p{Script=Myanmar}]/u;
/** Each piece is there, in this order and with whole words. */
function has_in_order(message: string, pieces: readonly string[]): boolean {
  let from = 0;
  return pieces.every((piece) => {
    for (let at = message.indexOf(piece, from); at >= 0; at = message.indexOf(piece, at + 1)) {
      from = at + piece.length;
      const cuts_a_word = (where: number) => {
        const around = message.slice(where - 1, where + 1);
        return /^[\p{L}\p{N}]{2}$/u.test(around) && !JOINED_WORDS.test(around);
      };
      if (!cuts_a_word(at) && !cuts_a_word(from)) return true;
    }
    return false;
  });
}
/** A model leaves out a sentence in the middle, with or without a mark for it. */
export function are_words_of(said: readonly string[], quoted: string): boolean {
  const messages = said.map(plain);
  const words = plain(quoted);
  if (!/[\p{L}\p{N}]/u.test(words)) return false;
  const parts = words.split(/ ?\[?(?:…|\.\.\.)\]? ?/).filter(Boolean);
  const sentences = parts.flatMap((part) => part.split(/(?<=[.!?]["')]?) /));
  return [[words], parts, sentences].some(
    (pieces) => pieces.length > 0 && messages.some((message) => has_in_order(message, pieces)),
  );
}

const guides = (slug: string) => /^(lessons|taste)\//.test(slug);
const folder_of = (slug: string) => slug.slice(0, slug.lastIndexOf('/'));
/** What is wrong with the changes. Empty when each one is allowed. */
export function wrong_changes(old_pages: Pages, pages: Pages, allowed: AllowedChange): string[] {
  const [before, after] = [text_of(old_pages), text_of(pages)];
  const messages = allowed.kind === 'filing' ? allowed.own_words : [];
  const in_folder = (pages: Pages, folder: string) =>
    [...pages].flatMap(([slug, page]) =>
      folder_of(slug) === folder && !slug.includes(IS_JOINED) ? remarks_of(page) : [],
    );
  const remarks_before = [...before.values()].flatMap(remarks_of);
  const wrong: string[] = [];
  for (const slug of new Set([...before.keys(), ...after.keys()])) {
    const [old, page] = [before.get(slug), after.get(slug)];
    if (old === page) continue;
    const say = (what: string) => wrong.push(`${slug}: ${what}`);
    const joins = allowed.kind === 'join' && guides(slug);
    const old_remarks = remarks_of(old);
    const remarks = remarks_of(page);
    const kept = joins ? in_folder(after, folder_of(slug)) : remarks;
    if (page === undefined && !(joins && old_remarks.length)) {
      say('it is gone');
      continue;
    }
    if (old_remarks.some((one) => !kept.includes(one))) say('an old remark is gone');
    if (page === undefined) continue;

    const known = new Set(old === undefined ? [] : entries(old));
    const added = entries(page).filter((one) => !known.has(one));
    for (const one of added)
      if (!SPEAKS_FOR_THE_USER.test(one) && !SHORT_HEADING.test(one) && !is_link_line(one))
        say(`this line is no remark and no link: ${one}`);
    const new_remarks = remarks.filter((one) => !old_remarks.includes(one));
    const is_good = (one: string) => {
      if (joins)
        return (
          slug.includes(IS_JOINED) ? remarks_before : in_folder(before, folder_of(slug))
        ).includes(one);
      const remark = read_remark(one);
      return (
        allowed.kind === 'filing' &&
        guides(slug) &&
        remark?.note === allowed.note &&
        are_words_of(messages, remark.words) &&
        !old_remarks.some((other) => {
          const present = read_remark(other);
          return present?.note === remark.note && present.words === remark.words;
        })
      );
    };
    for (const one of new_remarks) if (!is_good(one)) say(`this remark is not allowed: ${one}`);
    const has_a_reason =
      new_remarks.length > 0 ||
      (allowed.kind === 'filing' &&
        old_remarks.some((one) => read_remark(one)?.note === allowed.note));
    if (!has_a_reason && (old === undefined || point_of(old) !== point_of(page)))
      say(old === undefined ? 'it is new and has no remark' : 'its text changed without a remark');
  }
  return wrong;
}

/** Runs each agent that can change the pages, and takes back what it must not change. */
export class PageCheck {
  readonly #pages: LearnedPages;
  readonly #file: string;
  /** The file keeps the pages from before the agent, so a stop in the middle loses nothing. */
  constructor(pages: LearnedPages, file: string) {
    this.#pages = pages;
    this.#file = file;
  }
  async run<T>(allowed: AllowedChange, work: (before: Pages) => Promise<T>): Promise<T> {
    const note = allowed.kind === 'filing' ? [allowed.note] : [];
    const before = await this.#pages.read_guiding(note);
    atomic_write_json(this.#file, Object.fromEntries(before));
    try {
      const answer = await work(before);
      const wrong = wrong_changes(before, await this.#pages.read_guiding(note), allowed);
      if (wrong.length) throw new Error(`The pages go back, because ${wrong.join('\n')}`);
      rmSync(this.#file);
      return answer;
    } catch (error) {
      // When this fails too, the next work starts with it.
      await this.put_back().catch((problem: unknown) => {
        console.error('The memory could not put its pages back yet', problem);
      });
      throw error;
    }
  }
  /** Does nothing when the last agent ended and its changes were good. */
  async put_back(): Promise<void> {
    if (!existsSync(this.#file)) return;
    const before = new Map(
      Object.entries(JSON.parse(readFileSync(this.#file, 'utf8')) as Record<string, string>),
    );
    const notes = [...before.keys()].filter((slug) => slug.startsWith('sources/'));
    for (const slug of (await this.#pages.read_guiding(notes)).keys())
      if (!before.has(slug)) await this.#pages.remove(slug);
    for (const [slug, content] of before) await this.#pages.bring_back(slug, content);
    rmSync(this.#file);
  }
}

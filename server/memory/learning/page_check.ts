import { AGENT_FOLDERS } from '../brain/page_types.ts';
import { existsSync, readFileSync, rmSync } from 'node:fs';
import type { OwnWords } from './contracts.ts';
import { place_of, plain } from './exact_words.ts';
import { one_line, TIMELINE } from './page_parts.ts';
import { type LearnedPages } from './pages.ts';

/** GBrain adds such a block to a page by itself, at any time, when another page names it. */
const BLOCK_OF_GBRAIN =
  /(?:^## \w+\s+)?<!--- gbrain:([\w-]+):begin -->[\s\S]*?<!--- gbrain:\1:end -->\s*/gm;
const without_blocks = (page: string) => page.replace(BLOCK_OF_GBRAIN, '');
/** Each point of a list and each paragraph below the line, in one line. */
export function entries(page: string): string[] {
  const below = page.split(TIMELINE).slice(1).join('\n');
  return below
    .split(/\n\s*\n|\n(?=[-*#] ?)/)
    .map(one_line)
    .filter(Boolean);
}
const REMARK =
  /^- \*\*[^*]+\*\* \| \[\[([^\]]+)\]\](?: \([^)]*\))? [—–-]+ (?:removed[^"“]*)?["“](.+)["”] \[Source: User\b[^\]]*\]\.?$/i;
export function read_remark(entry: string): { note: string; words: string } | null {
  const [, note, words] = REMARK.exec(entry) ?? [];
  return note && words ? { note, words: plain(words) } : null;
}
/** What the User wrote in the messages of a note. */
export type OwnWordsOf = (note: string) => readonly OwnWords[];
interface Remark {
  readonly line: string;
  readonly words: string;
  /** The message that the words stand in. Null when nobody kept it. */
  readonly message: OwnWords | null;
}
/** A line has only its day. The time of the message and the place in it say which remark is newer. */
function newest_first(lines: readonly string[], own_words: OwnWordsOf): Remark[] {
  return lines
    .flatMap((line) => {
      const read = read_remark(line);
      if (!read) return [];
      const { note, words } = read;
      const [said] = own_words(note)
        .flatMap((message) => {
          const place = place_of(message.text, words);
          return place === null ? [] : [{ message, place }];
        })
        .sort((a, b) => b.message.at - a.message.at);
      const day = /\d{4}-\d\d-\d\d/.exec(line)?.[0] ?? '';
      const [message, place] = [said?.message ?? null, said?.place ?? 0];
      return [{ line, words, message, place, day }];
    })
    .sort(
      (a, b) =>
        b.day.localeCompare(a.day) ||
        (b.message?.at ?? 0) - (a.message?.at ?? 0) ||
        b.place - a.place,
    );
}
/** The words must stand in a message of the User, because an agent writes the pages. */
export const has_words_of_the_user = (content: string, own_words: OwnWordsOf): boolean =>
  newest_first(entries(without_blocks(content)), own_words).some(({ message }) => message !== null);
/** The remarks with the User's words, the newest first, and all that an agent wrote around them. */
export function remarks_and_summary(
  content: string,
  own_words: OwnWordsOf,
): { remarks: string; summary: string } {
  const page = without_blocks(content);
  const below = entries(page);
  const remarks = below.filter((one) => read_remark(one));
  const others = below.filter((one) => !remarks.includes(one));
  return {
    remarks: newest_first(remarks, own_words)
      .map(({ line }) => line)
      .join('\n'),
    summary: [page.split(TIMELINE)[0]!.trim(), ...others].join('\n'),
  };
}
export const native_page = (slug: string) =>
  (slug.startsWith('sources/') && !slug.startsWith('sources/notes/')) ||
  AGENT_FOLDERS.some((prefix) => slug.startsWith(prefix));
export interface PageCheckOptions {
  readonly pages: LearnedPages;
  readonly file: string;
}
/** Finish recovery of a snapshot left by a previous version. */
export class PageCheck {
  readonly #options: PageCheckOptions;
  constructor(options: PageCheckOptions) {
    this.#options = options;
  }
  /** Does nothing when the last agent ended and its changes were good. */
  async put_back(): Promise<void> {
    const { pages, file } = this.#options;
    if (!existsSync(file)) return;
    const before = new Map(
      Object.entries(JSON.parse(readFileSync(file, 'utf8')) as Record<string, string>),
    );
    const notes = [...before.keys()].filter((slug) => slug.startsWith('sources/'));
    for (const slug of (await pages.read_guiding(notes)).keys())
      if (!before.has(slug)) await pages.remove(slug);
    for (const [slug, content] of before) await pages.bring_back(slug, content);
    rmSync(file);
  }
}

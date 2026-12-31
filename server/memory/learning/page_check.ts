import { NATIVE_FOLDERS } from '../brain/page_types.ts';
import { existsSync, readFileSync, rmSync } from 'node:fs';
import type { OwnWords } from './contracts.ts';
import { exact_places, exact_words, plain } from './exact_words.ts';
import { TAKEN_OUT } from './note.ts';
import { one_line, TIMELINE } from './page_parts.ts';
import { type LearnedPages } from './pages.ts';

/** GBrain adds such a block to a page by itself, at any time, when another page names it. */
const BLOCK_OF_GBRAIN =
  /(?:^## \w+\s+)?<!--- gbrain:([\w-]+):begin -->[\s\S]*?<!--- gbrain:\1:end -->\s*/gm;
export const without_blocks = (page: string) => page.replace(BLOCK_OF_GBRAIN, '');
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
const SAYS_USER = /\[\s*Source\s*:(?:\[\[[^\]]*\]\]|[^\]])*?\bUser\b(?:\[\[[^\]]*\]\]|[^\]])*\]/gi;
const LINK = /\[\[([^\]|]+)[^\]]*\]\]/g;
const VERSION = /\((?:version \d+(?:, [\w.-]+)?|no version)\)/i;
/**
 * The line again, only from the saved words of the User. Any agent can write a line with
 * "Source: User" on a page. Null when the User did not write these words in that note.
 */
function saved_remark(entry: string, own_words: OwnWordsOf) {
  const text = entry.replace(SAYS_USER, '');
  const whole = /["“„«](.+)["”“»]/.exec(text)?.[1];
  if (text === entry || !whole) return null;
  const parts = [...text.matchAll(/["“„«]([^"“”„«»]+)["”“»]/g)].map(([, words]) => words);
  const around = text.replace(whole, '').replace(LINK, '');
  const says_removed = /\b(?:removed|withdrawn|took|taken)\b/i.test(around);
  const [said] = [...entry.matchAll(LINK)]
    .flatMap(([, note]) => own_words(note!).map((message) => ({ ...message, note: note! })))
    .flatMap((message) => {
      const words = [whole, parts.join(' … ')].find((one) => exact_places(message.text, one));
      if (!words) return [];
      const is_removed = message.answers === TAKEN_OUT;
      return [{ ...message, words, is_removed, fits: Number(is_removed === says_removed) }];
    })
    .sort((a, b) => b.fits - a.fits || b.at - a.at);
  if (!said) return null;
  const day = new Date(said.at * 1000).toISOString().slice(0, 10);
  const version = VERSION.exec(around)?.[0];
  const quote = `${said.is_removed ? 'removed ' : ''}"${exact_words([said.text], said.words)}"`;
  const only_the_quote = !/\p{L}/u.test(around.replace(VERSION, '').replace('removed', ''));
  return {
    at: said.at,
    place: exact_places(said.text, said.words)![0]![0],
    line: `- **${day}** | [[${said.note}]]${version ? ' ' + version : ''} — ${quote} [Source: User]`,
    around: only_the_quote
      ? []
      : [entry.replace(SAYS_USER, '[Source: an agent. The quoted words are under Remarks.]')],
  };
}
const NOT_FOUND = "[Source: an agent. The User's saved words do not have this.]";
/** What an agent wrote. It can look neither like words of the User nor like a part of the question. */
const by_an_agent = (text: string) =>
  text.replace(SAYS_USER, NOT_FOUND).replace(/^\s*#{1,3}(?=\s)/gm, '####');
/** The words must stand in a message of the User, because an agent writes the pages. */
export const has_words_of_the_user = (content: string, own_words: OwnWordsOf): boolean =>
  entries(without_blocks(content)).some((entry) => saved_remark(entry, own_words) !== null);
/** The remarks with the User's words, the newest first, and all that an agent wrote around them. */
export function remarks_and_summary(
  content: string,
  own_words: OwnWordsOf,
): { remarks: string; summary: string } {
  const page = without_blocks(content);
  const below = entries(page).map((entry) => ({ entry, remark: saved_remark(entry, own_words) }));
  return {
    remarks: below
      .flatMap(({ remark }) => remark ?? [])
      .sort((a, b) => b.at - a.at || b.place - a.place)
      .map(({ line }) => line)
      .join('\n'),
    summary: by_an_agent(
      [
        page.split(TIMELINE)[0]!.trim(),
        ...below.flatMap(({ entry, remark }) => remark?.around ?? [entry]),
      ].join('\n'),
    ),
  };
}
export const native_page = (slug: string) =>
  (slug.startsWith('sources/') && !slug.startsWith('sources/notes/')) ||
  NATIVE_FOLDERS.some((prefix) => slug.startsWith(prefix));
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

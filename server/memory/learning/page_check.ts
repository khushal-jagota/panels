/**
 * A lesson or a taste page speaks for the User. Each new remark in one has the User's exact words from
 * the note that the agent files, and a second model says that the page means the same.
 */
import { existsSync, readFileSync, rmSync } from 'node:fs';
import { atomic_write_json } from '../../environments/updates/attempts.ts';
import type { LessonNotUsed, WhyNotUsed } from '../contracts.ts';
import type { KeptWords } from './contracts.ts';
import { are_words_of, place_of, plain } from './exact_words.ts';
import { links_in, one_line, TIMELINE } from './page_parts.ts';
import { above_timeline, IS_JOINED, type LearnedPages } from './pages.ts';
import { fault_of, type PageOfTheUser } from './second_reader.ts';

type Pages = ReadonlyMap<string, string>;
export type AllowedChange =
  /** New remarks from the words of the User in this one note. */
  | { readonly kind: 'filing'; readonly note: string }
  /** The same remarks in fewer pages. */
  | { readonly kind: 'join' }
  /** Lines that name another page. */
  | { readonly kind: 'links' };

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
/** What the User wrote in the messages of a note. */
export type OwnWordsOf = (note: string) => readonly KeptWords[];
interface Remark {
  readonly line: string;
  readonly words: string;
  /** The message that the words stand in. Null when nobody kept it. */
  readonly message: KeptWords | null;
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
/** What an agent reads first. GBrain writes the other fields at the top itself. */
const point_of = (page: string) =>
  [/^type:.*$/m.exec(page)?.[0], title_of(page), one_line(above_timeline(page))].join('\n');
/** GBrain writes a long title over more than one line. */
const title_of = (page: string) =>
  one_line(/^title:(.*(?:\n[ \t]+.*)*)/m.exec(page)?.[1] ?? '')
    .replace(/^[>|][-+]? /, '')
    .replace(/^(['"])(.*)\1$/, '$2');

const guides = (slug: string) => /^(lessons|taste)\//.test(slug);
const folder_of = (slug: string) => slug.slice(0, slug.lastIndexOf('/'));
interface WrongChange {
  readonly slug: string;
  readonly what: string;
}
/** What is wrong with the changes. Empty when each one is allowed. */
function wrong_changes(
  old_pages: Pages,
  pages: Pages,
  allowed: AllowedChange,
  messages: readonly string[],
): WrongChange[] {
  const [before, after] = [text_of(old_pages), text_of(pages)];
  const in_folder = (pages: Pages, folder: string) =>
    [...pages].flatMap(([slug, page]) =>
      folder_of(slug) === folder && !slug.includes(IS_JOINED) ? remarks_of(page) : [],
    );
  const remarks_before = [...before.values()].flatMap(remarks_of);
  const wrong: WrongChange[] = [];
  for (const slug of new Set([...before.keys(), ...after.keys()])) {
    const [old, page] = [before.get(slug), after.get(slug)];
    if (old === page) continue;
    const say = (what: string) => wrong.push({ slug, what });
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

/** What a second model reads: each page that speaks for the User and that says something new. */
function pages_to_read(old_pages: Pages, pages: Pages): string[] {
  const [before, after] = [text_of(old_pages), text_of(pages)];
  const old_points = new Set([...before.values()].map(point_of));
  return [...after].flatMap(([slug, page]) => {
    const old = before.get(slug);
    // The weekly join keeps a copy of each page that it joined. A search still finds it.
    const is_copy = slug.includes(IS_JOINED) && old_points.has(point_of(page));
    if (!guides(slug) || is_copy || old === page) return [];
    // One more remark below the same text says nothing new.
    return old === undefined || point_of(old) !== point_of(page) ? [slug] : [];
  });
}
/** The weekly join moves remarks inside a folder, so the folder goes back, with the copies of its pages. */
function all_of_a_join(
  old_pages: Pages,
  pages: Pages,
  stopped: readonly string[],
): readonly string[] {
  const [before, after] = [text_of(old_pages), text_of(pages)];
  const has_one = (page: string | undefined, remarks: ReadonlySet<string>) =>
    remarks_of(page).some((one) => remarks.has(one));
  const moved = new Set(stopped.flatMap((slug) => remarks_of(after.get(slug))));
  const old = [...before].filter(([slug]) => !slug.includes(IS_JOINED));
  const folders = new Set(
    old.filter(([, page]) => has_one(page, moved)).map(([slug]) => folder_of(slug)),
  );
  const in_folders = old.filter(([slug]) => folders.has(folder_of(slug)));
  const remarks = new Set(in_folders.flatMap(([, page]) => remarks_of(page)));
  return [...new Set([...before.keys(), ...after.keys()])].filter((slug) =>
    slug.includes(IS_JOINED) ? has_one(after.get(slug), remarks) : folders.has(folder_of(slug)),
  );
}
/** GBrain wants this behind each statement. */
const CITATION = / ?\[Source:[^\]]*\]/g;
const words_of_page = (page: string) => ({
  title: title_of(page),
  text: above_timeline(page).replace(CITATION, ''),
});
/** The page without each line below its text that names one of these pages. */
function without_links_to(page: string, gone: readonly string[]): string {
  const [top, ...below] = page.split(TIMELINE);
  const lines = below.join(TIMELINE).split('\n');
  return [top, lines.filter((line) => !gone.some((slug) => line.includes(slug))).join('\n')].join(
    TIMELINE,
  );
}

/** A page that did not go into the memory, because the second model stopped it. */
export interface StoppedPage {
  readonly slug: string;
  readonly title: string;
  readonly text: string;
  /** The new words of the User in it. */
  readonly said: LessonNotUsed['said'];
  readonly why: WhyNotUsed;
}
/** Nobody may see the text of such a page, so it has none. */
export interface RefusedPage {
  readonly faults: readonly string[];
  /** The page as it was before, which stands again. Null when it was new. */
  readonly old_title: string | null;
  /** The new words in it that the User really said. */
  readonly said: LessonNotUsed['said'];
}
export interface PageCheckOptions {
  readonly pages: LearnedPages;
  /** The file keeps the pages from before the agent, so a stop in the middle loses nothing. */
  readonly file: string;
  readonly own_words: OwnWordsOf;
  /** What an agent wrote to the User after each of these links. A link without such a text is left out. */
  written_after(links: readonly string[]): PageOfTheUser['links'];
  /** Asks the second model. */
  ask(text: string): Promise<string>;
}
export interface CheckedWork<T> {
  readonly answer: T;
  /** The second model stopped them. */
  readonly stopped: readonly StoppedPage[];
  /** The code refused them in a filing. They went back alone. */
  readonly refused: readonly RefusedPage[];
}
/** Runs each agent that can change the pages, and takes back what it must not change. */
export class PageCheck {
  readonly #options: PageCheckOptions;
  constructor(options: PageCheckOptions) {
    this.#options = options;
  }
  async run<T>(
    allowed: AllowedChange,
    work: (before: Pages) => Promise<T>,
  ): Promise<CheckedWork<T>> {
    const { pages, file, own_words } = this.#options;
    const note = allowed.kind === 'filing' ? [allowed.note] : [];
    const before = await pages.read_guiding(note);
    atomic_write_json(file, Object.fromEntries(before));
    try {
      const answer = await work(before);
      const after = await pages.read_guiding(note);
      const messages = note.flatMap(own_words).map(({ text }) => text);
      const wrong = wrong_changes(before, after, allowed, messages);
      if (wrong.length && allowed.kind !== 'filing')
        throw new Error(
          `The pages go back, because ${wrong.map(({ slug, what }) => `${slug}: ${what}`).join('\n')}`,
        );
      const wrong_pages = new Set(wrong.map(({ slug }) => slug));
      const good = new Map([...after].filter(([slug]) => !wrong_pages.has(slug)));
      const stopped = await this.#read_again(before, good, allowed);
      const refused = [...wrong_pages].map((slug) => {
        const old = guides(slug) ? before.get(slug) : undefined;
        const added = remarks_of(after.get(slug)).filter((one) => !remarks_of(old).includes(one));
        return {
          faults: wrong.filter((one) => one.slug === slug).map(({ what }) => `${slug}: ${what}`),
          old_title: old === undefined ? null : title_of(old),
          said: newest_first(added, own_words).flatMap(({ words, message }) =>
            message ? [{ words, answered: message.answered }] : [],
          ),
        };
      });
      const back = [...wrong_pages, ...stopped.map(({ slug }) => slug)];
      if (back.length) await this.#take_back(before, after, back, allowed);
      rmSync(file);
      return { answer, stopped, refused };
    } catch (error) {
      // When this fails too, the next work starts with it.
      await this.put_back().catch((problem: unknown) => {
        console.error('The memory could not put its pages back yet', problem);
      });
      throw error;
    }
  }
  async #read_again(before: Pages, after: Pages, { kind }: AllowedChange): Promise<StoppedPage[]> {
    const { own_words, ask } = this.#options;
    const stopped: StoppedPage[] = [];
    for (const slug of pages_to_read(before, after)) {
      const page = without_blocks(after.get(slug)!);
      const { title, text } = words_of_page(page);
      const remarks = remarks_of(page);
      const comes_from = [...text_of(before)].flatMap(([other, content]) =>
        other === slug ||
        (kind === 'join' &&
          guides(other) &&
          !other.includes(IS_JOINED) &&
          remarks_of(content).some((one) => remarks.includes(one)))
          ? [content]
          : [],
      );
      const old = comes_from.flatMap(remarks_of);
      const quoted = newest_first(remarks, own_words).map((one) => ({
        ...one,
        is_new: !old.includes(one.line),
      }));
      const why = await fault_of(
        {
          title,
          text,
          quoted,
          before: comes_from.map(words_of_page),
          links: this.#options.written_after(links_in(text)),
        },
        ask,
      );
      if (why === null) continue;
      const said = quoted
        .filter(({ is_new }) => is_new)
        .map(({ words, message }) => ({ words, answered: message?.answered ?? null }));
      stopped.push({ slug, title, text, said, why });
    }
    return stopped;
  }
  /** The other pages stay. */
  async #take_back(
    before: Pages,
    after: Pages,
    stopped: readonly string[],
    { kind }: AllowedChange,
  ): Promise<void> {
    const { pages } = this.#options;
    const slugs = kind === 'join' ? all_of_a_join(before, after, stopped) : stopped;
    for (const slug of slugs) {
      const old = before.get(slug);
      if (old === undefined) await pages.remove(slug);
      else if (old !== after.get(slug)) await pages.bring_back(slug, old);
    }
    const gone = slugs.filter((slug) => !before.has(slug));
    if (!gone.length) return;
    const names_one = [...after].filter(
      ([slug, page]) => !slugs.includes(slug) && gone.some((one) => page.includes(one)),
    );
    for (const { slug, content } of await pages.read(names_one.map(([slug]) => slug)))
      await pages.write(slug, without_links_to(content, gone));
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

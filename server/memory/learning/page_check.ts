import { NATIVE_FOLDERS } from '../brain/page_types.ts';
import { existsSync, readFileSync, rmSync } from 'node:fs';
import { atomic_write_json } from '../../environments/updates/attempts.ts';
import type { MemoryTools } from '../agents/tools.ts';
import { is_record } from '../../core/records.ts';
import { clean_text } from '../secrets.ts';
import { randomUUID } from 'node:crypto';
import { with_free_addresses } from './taken_back.ts';
import type { OwnWords } from './contracts.ts';
import { are_words_of, exact_words, place_of, plain } from './exact_words.ts';
import { one_line, TIMELINE } from './page_parts.ts';
import { above_timeline, IS_JOINED, type LearnedPages } from './pages.ts';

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
export function entries(page: string): string[] {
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

const guides = (slug: string) => /^(lessons|taste|how-we-work|in-projects)\//.test(slug);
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

export const native_page = (slug: string) =>
  NATIVE_FOLDERS.some((prefix) => slug.startsWith(prefix));
const links = (slug: string) => slug.startsWith('taste/links/');
const available = (slug: string) =>
  (guides(slug) || native_page(slug)) &&
  !slug.includes(IS_JOINED) &&
  /^[-a-z0-9_]+(?:\/[-a-z0-9_]+)+$/.test(slug);
const fail = (text: string) => ({ is_error: true, text, notices: [] });
const reply = (value: unknown) => ({ is_error: false, text: JSON.stringify(value), notices: [] });

/** A back-link appends a short reference to an existing page. */
export function link_tools(
  pages: LearnedPages,
  missing: readonly string[],
  use: MemoryTools['use'],
): MemoryTools['use'] {
  const targets = new Map<string, Set<string>>();
  for (const line of missing) {
    const [slug, target] = line.split(' <- ');
    if (!slug || !target || !available(slug)) continue;
    if (!targets.has(slug)) targets.set(slug, new Set());
    targets.get(slug)!.add(target);
  }
  return async (name, input) => {
    if (
      !is_record(input) ||
      typeof input.slug !== 'string' ||
      (input.source_id && input.source_id !== 'default')
    )
      return fail('Choose a listed page.');
    const { slug } = input;
    const allowed = targets.get(slug);
    if (!allowed || (name !== 'get_page' && name !== 'put_page'))
      return fail('Use get_page and put_page on the listed pages.');
    const page = await pages.current(slug);
    if (!page || page.from_outside || page.trust_tier === 'external_untrusted')
      return fail('This page is not available.');
    if (name === 'get_page') return reply({ slug, content: page.content, revision: page.revision });
    if (page.revision !== input.expected_revision)
      return fail('revision_conflict: read the page again.');
    const before = page.content.trimEnd();
    if (
      (guides(slug) && !before.includes(TIMELINE)) ||
      typeof input.content !== 'string' ||
      !input.content.startsWith(before + '\n') ||
      clean_text(input.content) !== input.content
    )
      return fail('Append the reference below the timeline.');
    const added = input.content.slice(before.length).trim().split('\n');
    for (const line of added) {
      const refs = [...line.matchAll(/\[\[([^\]\s]+)\]\]|\[[^\[\]]+\]\(([^)\s]+)\)/g)];
      if (
        !/^[-*] /.test(line) ||
        refs.length !== 1 ||
        !allowed.has(refs[0]![1] ?? refs[0]![2]!) ||
        !is_link_line(line) ||
        SPEAKS_FOR_THE_USER.test(line) ||
        /[<>]/.test(line)
      )
        return fail('Add only a short link to the requested page.');
    }
    return use('put_page', {
      slug,
      expected_revision: page.revision,
      request_id: randomUUID(),
      content: input.content,
      content_origin: 'inferred',
    });
  };
}

const addresses = (page: string) => [
  ...new Set(
    (page.match(/https?:\/\/[^\s<>"'\x60\])]+/gi) ?? []).map((url) =>
      url.replace(/[.,;:!?]+$/, ''),
    ),
  ),
];
function proved_links(content: string, own_words: OwnWordsOf) {
  return content.split('\n').flatMap((line) => {
    const item = read_remark(line);
    if (!item) return [];
    const exact = exact_words(
      own_words(item.note).map((one) => one.text),
      item.words,
    );
    return exact ? [exact] : [];
  });
}
async function add_links(
  pages: LearnedPages,
  use: MemoryTools['use'],
  slug: string,
  old: string,
  content: string,
  lines: string[],
  note: string,
) {
  const known = new Set(addresses(old));
  const links = addresses(content);
  if (!links.length) return fail('A link needs its address.');
  if (links.length > 1 && lines.some((line) => !addresses(line).some((url) => links.includes(url))))
    return fail('Each remark needs its link.');
  let current = old;
  for (const address of links) {
    const matched = lines.filter((line) => addresses(line).includes(address));
    const remarks = links.length === 1 ? lines : matched;
    if (!remarks.length) return fail('Each link needs its remark.');
    for (const line of remarks) {
      const parts = /^- \*\*(\d{4}-\d\d-\d\d)\*\* \| .+? — (.+)$/.exec(line);
      if (!parts) return fail('Use a dated remark.');
      const [, date, summary] = parts;
      const source = '[[' + note + ']] (' + address + ')';
      const entry = '- **' + date + '** | ' + source + ' — ' + summary;
      if (current.split('\n').includes(entry)) continue;
      const result = await use('add_timeline_entry', {
        slug,
        date,
        source,
        summary,
        request_id: randomUUID(),
        ...(!known.has(address) ? { detail: one_line(above_timeline(content)) } : {}),
      });
      const saved = await pages.current(slug);
      if (result.is_error || !saved?.content.split('\n').includes(entry))
        return fail('Read the link page again.');
      current = saved.content;
      known.add(address);
    }
  }
  return reply({ slug, revision: (await pages.current(slug))?.revision });
}

const schema = ['schema_graph', 'schema_explain_type', 'get_active_schema_pack'];
const searches = [
  'search',
  'search_exact',
  'query',
  'recall',
  'list_pages',
  'find_pages',
  'entity',
  'get_links',
  'get_backlinks',
  'get_timeline',
];
export const filing_commands = [
  ...schema,
  ...searches,
  'get_page',
  'put_page',
  'get_write_request',
  'add_timeline_entry',
  'add_link',
];

/** Use only the default source. Keep GBrain's cursor, notices and refusal intact. */
async function read_for_filing(
  use: MemoryTools['use'],
  name: string,
  input: Record<string, unknown>,
  note: string,
  own_words: OwnWordsOf,
) {
  if (schema.includes(name)) return use(name, input);
  if (!searches.includes(name) && name !== 'get_page') return fail('Use list_commands.');
  const { slug } = input;
  if (name === 'get_page' || name.startsWith('get_')) {
    if (typeof slug !== 'string' || (slug !== note && !available(slug)))
      return fail('This page is not available.');
  }
  const result = await use(name, {
    ...input,
    source_ids: undefined,
    source_id: 'default',
    ...(name === 'recall' ? {} : { include_deleted: false }),
    ...(name === 'get_page' &&
    !input.body &&
    !input.cursor &&
    !input.bytes &&
    !input.lines &&
    !input.around_chunk_id
      ? { body: 'window', view: 'markdown', include_content: false }
      : {}),
  });
  if (result.is_error) return result;
  const data = JSON.parse(result.text);
  if (name === 'get_page') {
    if (data.error) return fail(result.text);
    if (data.slug !== slug || data.source_id !== 'default')
      return fail('This page is not available.');
    if (typeof data.content === 'string') {
      data.remark_times = newest_first(entries(data.content), own_words).flatMap(
        ({ words, message }) =>
          message ? [{ words, utc: new Date(message.at * 1000).toISOString() }] : [],
      );
    }
  }
  const scoped = Array.isArray(data)
    ? data.filter(
        (row) =>
          is_record(row) &&
          (!row.source_id || row.source_id === 'default') &&
          (!row.slug || row.slug === note || (typeof row.slug === 'string' && available(row.slug))),
      )
    : data;
  return { ...result, text: JSON.stringify(scoped) };
}
/** Validate a single replacement before GBrain commits it. Another filing can change the same page. */
export function filing_tools(
  pages: LearnedPages,
  note: string,
  own_words: OwnWordsOf,
  only_taste: boolean,
  use: MemoryTools['use'],
  routes: readonly {
    words: string[];
    folder: string | undefined;
    project: boolean;
    craft: boolean;
  }[],
  projects: ReadonlySet<string>,
) {
  const refused = new Set<string>();
  const held = new Map<string, { words: string[]; needs_summary: boolean }>();
  function unavailable(slug: string) {
    if (!held.has(slug))
      held.set(slug, { words: own_words(note).map((one) => one.text), needs_summary: false });
  }
  const unsaved = new Map<string, Set<string>>();
  const unidentified = new Set<string | null>();
  function track_write(slug: string, items: ReturnType<typeof read_remark>[]) {
    const words = unsaved.get(slug) ?? new Set<string>();
    if (!items.length) unidentified.add(slug);
    for (const item of items) {
      if (item?.note === note && routes.some((route) => route.words.includes(item.words)))
        words.add(item.words);
      else unidentified.add(slug);
    }
    unsaved.set(slug, words);
  }
  const updated_summaries = new Set<string>();
  const filed = new Map<string, string[]>();
  const note_words = (content: string) =>
    remarks_of(content).flatMap((line) => {
      const date = /^- \*\*(\d{4}-\d{2}-\d{2})\*\*/.exec(line)?.[1];
      if (
        !date ||
        !Number.isFinite(Date.parse(date)) ||
        new Date(date).toISOString().slice(0, 10) !== date
      )
        return [];
      const item = read_remark(line);
      return item?.note === note ? [item.words] : [];
    });
  async function saved_words(slug: string, duplicate: boolean) {
    if (refused.has(slug)) return [];
    const saved = filed.get(slug);
    if (saved) return saved;
    if (!duplicate || !available(slug) || (only_taste && slug.startsWith('lessons/'))) return [];
    const page = await pages.current(slug);
    if (!page || page.from_outside || page.trust_tier === 'external_untrusted') return [];
    return note_words(page.content);
  }
  const record = (slug: string, content: string) => {
    unidentified.delete(slug);
    filed.set(slug, note_words(content));
    // A corrected project can put the same words on another page. A held summary still needs its own repair.
    for (const [address, words] of unsaved) {
      if (!held.has(address)) for (const quote of filed.get(slug)!) words.delete(quote);
    }
  };
  const save = with_free_addresses(use);
  const command: MemoryTools['use'] = async (name, input) => {
    if (!is_record(input)) {
      if (name === 'put_page') unidentified.add(null);
      return fail('A command needs its arguments.');
    }
    if (name !== 'put_page') {
      const result = await read_for_filing(use, name, input, note, own_words);
      if (
        name === 'get_page' &&
        result.is_error &&
        result.text === 'This page is not available.' &&
        typeof input.slug === 'string' &&
        available(input.slug) &&
        !links(input.slug)
      ) {
        refused.add(input.slug);
        unavailable(input.slug);
      }
      return result;
    }
    if (typeof input.content !== 'string' || typeof input.slug !== 'string') {
      unidentified.add(typeof input.slug === 'string' ? input.slug : null);
      return fail('Use put_page with the complete page.');
    }
    const { slug } = input;
    if (
      !available(slug) ||
      (only_taste && slug.startsWith('lessons/')) ||
      (input.source_id && input.source_id !== 'default')
    ) {
      const quotes = remarks_of(input.content).map(read_remark);
      track_write(slug, quotes);
      return fail('This folder is not available.');
    }
    refused.add(slug);
    const content = clean_text(input.content);
    const old = await pages.current(slug);
    const lines = remarks_of(content);
    const existing = remarks_of(old?.content);
    const added = lines.filter((line) => !existing.includes(line)).map((line) => read_remark(line));
    track_write(
      slug,
      added.length ? added : lines.map(read_remark).filter((item) => item?.note === note),
    );
    const folder = slug.startsWith('in-projects/') ? slug.split('/')[1] : undefined;
    if (folder !== undefined && !projects.has(folder)) return fail('Use a saved project folder.');
    const chosen = new Set<(typeof routes)[number]>();
    for (const item of added) {
      const matches = routes.filter((route) => item && route.words.includes(item.words));
      if (!matches.length) return fail('Use a complete quotation from the list.');
      if (!folder) {
        if (matches.every((route) => route.project))
          return fail('This remark needs a project page.');
        continue;
      }
      const project = matches.filter((route) => route.project);
      const specific = project.length ? project : matches;
      const fixed = specific.find((route) => route.folder && route.folder !== folder);
      if (fixed) return fail(`Use in-projects/${fixed.folder}/ for this remark.`);
      for (const route of specific) chosen.add(route);
    }
    const known = new Set(addresses(old?.content ?? ''));
    const sources = own_words(note).flatMap((one) => [one.text, one.answered ?? '', one.answers]);
    const supplied = new Set(sources.flatMap(addresses));
    if (addresses(content).some((url) => !known.has(url) && !supplied.has(url)))
      return fail('Use a link from the conversation.');
    if (!links(slug) && (old?.from_outside || old?.trust_tier === 'external_untrusted')) {
      unavailable(slug);
      return fail('This page is not available.');
    }
    if ((old?.revision ?? null) !== (input.expected_revision ?? null))
      return fail(
        'revision_conflict: read get_page with include_content and use its revision as expected_revision.',
      );
    if (!links(slug) && /^trust_tier:\s*['"]?external_untrusted/m.test(content))
      return fail('This page contains material from outside.');
    const problems = wrong_changes(
      new Map(old && !links(slug) ? [[slug, old.content]] : []),
      new Map([[slug, content]]),
      { kind: 'filing', note },
      own_words(note).map((one) => one.text),
    );
    if (problems.length) return fail(problems.map((one) => one.what).join('\n'));
    if (
      !lines.length ||
      !lines.every((line) => {
        const item = read_remark(line);
        return (
          item &&
          are_words_of(
            own_words(item.note).map((one) => one.text),
            item.words,
          )
        );
      })
    )
      return fail('Each remark must quote the User in its own note.');
    if (links(slug) && old) {
      const appended = await add_links(pages, use, slug, old.content, content, lines, note);
      if (!appended.is_error) {
        record(slug, (await pages.current(slug))?.content ?? '');
        refused.delete(slug);
      }
      return appended;
    }
    for (const route of chosen) {
      route.folder = folder;
      if (!route.craft) route.project = true;
    }
    const result = await save(name, {
      slug,
      content,
      source_id: 'default',
      request_id: input.request_id ?? randomUUID(),
      ...(old ? { expected_revision: old.revision } : {}),
      content_origin: links(slug) ? 'tool_output' : 'inferred',
      refuse_lowering: true,
    });
    if (result.is_error) {
      if (old && !links(slug) && result.text.includes('trust_lowering_refused')) {
        const additions = lines.filter((line) => !existing.includes(line));
        // A timeline append cannot repair the refused summary, even if it succeeds.
        const prior = held.get(slug);
        const words = new Set(prior?.needs_summary ? prior.words : []);
        for (const line of lines) {
          const one = read_remark(line);
          if (one?.note === note) words.add(one.words);
        }
        held.set(slug, { words: [...words], needs_summary: true });
        for (const quote of words) unsaved.get(slug)!.add(quote);
        for (const line of additions) {
          const match = /^- \*\*(\d{4}-\d\d-\d\d)\*\* \| (.+?) — (.+)$/.exec(line);
          if (!match) return fail('The dated remark was not filed.');
          const [, date, source, summary] = match;
          const added = await use('add_timeline_entry', {
            slug,
            date,
            source,
            summary,
            request_id: randomUUID(),
          });
          if (added.is_error || !remarks_of((await pages.current(slug))?.content).includes(line))
            return fail('The dated remark was not filed.');
        }
        return fail('The remarks are saved. The summary still needs an update.');
      }
      return fail(
        result.text.includes('revision_conflict')
          ? 'revision_conflict: read the page again.'
          : 'The page was not saved.',
      );
    }
    const saved = await pages.current(slug);
    if (!saved || !lines.every((line) => remarks_of(saved.content).includes(line)))
      return fail('Read the page again. A remark is missing.');
    if (one_line(above_timeline(saved.content)) !== one_line(above_timeline(old?.content ?? ''))) {
      updated_summaries.add(slug);
      held.delete(slug);
    }
    refused.delete(slug);
    record(slug, saved.content);
    return reply({ slug, revision: saved.revision });
  };
  const held_for = (words: string[]) =>
    [...held.keys()].some((slug) => {
      const quotes = unsaved.get(slug);
      return !quotes || unidentified.has(slug) || words.some((quote) => quotes.has(quote));
    });
  const failed = (words: string[]) =>
    unidentified.size > 0 ||
    [...unsaved.values()].some((quotes) => words.some((quote) => quotes.has(quote)));
  return { command, failed, saved_words, held, held_for, updated_summaries };
}

export interface PageCheckOptions {
  readonly pages: LearnedPages;
  /** The file keeps the pages from before the agent, so a stop in the middle loses nothing. */
  readonly file: string;
}
/** Runs each agent that can change the pages, and takes back what it must not change. */
export class PageCheck {
  readonly #options: PageCheckOptions;
  constructor(options: PageCheckOptions) {
    this.#options = options;
  }
  async run<T>(
    allowed: Exclude<AllowedChange, { kind: 'filing' }>,
    work: () => Promise<T>,
  ): Promise<T> {
    const { pages, file } = this.#options;
    const before = await pages.read_guiding([]);
    atomic_write_json(file, Object.fromEntries(before));
    try {
      const answer = await work();
      const wrong = wrong_changes(before, await pages.read_guiding([]), allowed, []);
      if (wrong.length)
        throw new Error(wrong.map(({ slug, what }) => slug + ': ' + what).join('\n'));
      rmSync(file);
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

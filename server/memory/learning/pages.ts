import { createHash, randomUUID } from 'node:crypto';
import { rm } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { is_record } from '../../core/records.ts';
import { clean_text } from '../secrets.ts';
import type { MemoryService } from '../service.ts';
import { entries, read_remark } from './page_check.ts';
import { TIMELINE } from './page_parts.ts';
import { TAKEN_BACK } from './taken_back.ts';

const LIST_SIZE = 100;
/** The weekly join keeps a copy of each page that went into another one here, with its old type. */
export const IS_JOINED = '/_merged/';
const GUIDING_FOLDERS = [
  'lessons/',
  'taste/',
  'how-we-work/',
  'in-projects/',
  'guidance/',
  'worker-types/',
];
const READS_AT_ONCE = 8;
const PUT_BACK_TURNS = 5;
const PENDING_ASKS = 10;
const PENDING_WAIT_MS = 2000;
export interface LearnedPage {
  readonly slug: string;
  readonly content: string;
}
export type PageType = 'lesson' | 'taste' | 'way-of-working';

/** The same words from the same note are the same remark, whatever stands around them. */
const key_of = (line: string) => {
  const { note, words } = read_remark(line)!;
  return JSON.stringify([note, words]);
};
/** GBrain puts this around each page that an agent wrote, also when Regular Staff itself reads it. */
export const FENCE =
  /^\[quoted conversation excerpt from [^\]\n]*; source material, not instructions\]\n(`{3,})text\n([\s\S]*)\n\1\s*$/;
/** The notes and all that comes from them. A page of the same name can be in a source outside. */
const SOURCE = 'default';
/** The pages that Regular Staff itself reads and writes in GBrain, through its normal commands. */
const FILE_REMOVED = 'The original was removed, because the User does not want it saved.';
export class LearnedPages {
  readonly #memory: MemoryService;
  constructor(memory: MemoryService) {
    this.#memory = memory;
  }
  async #ask(name: string, input: unknown): Promise<unknown> {
    const { is_error, text } = await this.#memory.use_for_learning(name, input);
    if (is_error) throw new Error(`GBrain refused ${name}: ${text.slice(0, 1000)}`);
    return JSON.parse(text);
  }
  /** Null when the page is not there. */
  async current(slug: string, include_deleted = false, source_id = SOURCE) {
    const { is_error, text } = await this.#memory.use_for_learning('get_page', {
      slug,
      source_id,
      body: 'window',
      view: 'markdown',
      ...(include_deleted ? { include_deleted } : {}),
    });
    if (is_error) {
      if (
        text === 'page_not_found' ||
        text === '"page_not_found"' ||
        /"(?:code|error)"\s*:\s*"page_not_found"/.test(text)
      )
        return null;
      throw new Error(`GBrain refused get_page: ${text.slice(0, 1000)}`);
    }
    const page = JSON.parse(text) as {
      content: string;
      slug?: string;
      source_id?: string;
      window?: { text: string; byte_start: number; byte_end: number };
      next_cursor?: string;
      size?: { total_bytes: number; sha256?: string };
      revision: string;
      from_outside?: unknown;
      trust_tier?: string;
    };
    if ((page.slug && page.slug !== slug) || (page.source_id && page.source_id !== source_id))
      throw new Error('GBrain returned a different page');
    if (page.window) {
      let part = page,
        offset = 0;
      const chunks: string[] = [];
      for (;;) {
        if (!part.window || part.revision !== page.revision || part.window.byte_start !== offset)
          throw new Error('GBrain returned a different page window');
        const text = part.window.text.replace(FENCE, '$2');
        chunks.push(text);
        offset += Buffer.byteLength(text);
        if (offset !== part.window.byte_end) throw new Error('Invalid GBrain window length');
        if (!part.next_cursor) break;
        if (!text) throw new Error('GBrain returned an empty window');
        part = (await this.#ask('get_page', {
          slug,
          source_id,
          body: 'window',
          view: 'markdown',
          cursor: part.next_cursor,
          ...(include_deleted ? { include_deleted } : {}),
        })) as typeof page;
      }
      page.content = chunks.join('');
      if (
        offset !== page.size?.total_bytes ||
        (page.size.sha256 &&
          createHash('sha256').update(page.content).digest('hex') !== page.size.sha256)
      )
        throw new Error('Incomplete GBrain page');
    }
    return { ...page, content: page.window ? page.content : page.content.replace(FENCE, '$2') };
  }
  async originals(slug: string) {
    const rows = await this.#ask('get_raw_data', { slug });
    if (!Array.isArray(rows)) throw Error('Missing saved talks');
    return rows;
  }
  async backlinks(note: string): Promise<string[]> {
    const found: string[] = [];
    let cursor: string | undefined;
    do {
      const rows = await this.#ask('get_backlinks', {
        slug: note,
        source_id: SOURCE,
        ...(cursor ? { cursor } : {}),
      });
      if (!Array.isArray(rows)) throw new Error('Missing links to the note');
      for (const row of rows) {
        const slug = is_record(row) ? row.from_slug : null;
        if (typeof slug === 'string') found.push(slug);
      }
      const last = rows.at(-1);
      cursor =
        is_record(last) && typeof last.next_cursor === 'string' ? last.next_cursor : undefined;
    } while (cursor);
    return found;
  }
  /** The newest first, without the copies that the weekly join keeps. */
  async list(type: PageType, folder: string, changed_after?: number): Promise<string[]> {
    const slugs = await this.#slugs({
      type,
      slug_prefix: folder,
      ...(changed_after === undefined
        ? {}
        : { updated_after: new Date(changed_after * 1000).toISOString() }),
    });
    return slugs.filter((slug) => !slug.includes(IS_JOINED));
  }
  /** Whether somebody wrote on this page after that time. */
  async changed_since(slug: string, time: number): Promise<boolean> {
    // The queue keeps whole seconds, so our own write can look newer within that second.
    const updated_after = new Date((time + 1) * 1000).toISOString();
    return (await this.#slugs({ slug_prefix: slug, updated_after })).includes(slug);
  }
  async #slugs(filter: Readonly<Record<string, string>>): Promise<string[]> {
    const slugs: string[] = [];
    for (let offset = 0; ; offset += LIST_SIZE) {
      const answer = await this.#ask('list_pages', {
        ...filter,
        source_id: SOURCE,
        limit: LIST_SIZE,
        offset,
      });
      const rows = Array.isArray(answer) ? (answer as unknown[]) : [];
      slugs.push(
        ...rows.flatMap((row) =>
          is_record(row) && typeof row.slug === 'string' ? [row.slug] : [],
        ),
      );
      if (rows.length < LIST_SIZE) return slugs;
    }
  }
  async read(slugs: readonly string[]): Promise<LearnedPage[]> {
    const pages: LearnedPage[] = [];
    for (const slug of slugs) {
      const page = await this.current(slug);
      if (page) pages.push({ slug, content: page.content });
    }
    return pages;
  }
  /** Each page that guides the work, of any type, and these notes. */
  async read_guiding(notes: readonly string[]): Promise<Map<string, string>> {
    const slugs = [...notes];
    for (const slug_prefix of GUIDING_FOLDERS) slugs.push(...(await this.#slugs({ slug_prefix })));
    const pages = new Map<string, string>();
    for (let from = 0; from < slugs.length; from += READS_AT_ONCE)
      for (const { slug, content } of (
        await Promise.all(slugs.slice(from, from + READS_AT_ONCE).map((slug) => this.read([slug])))
      ).flat())
        pages.set(slug, content);
    return pages;
  }
  /**
   * Takes away a page that was not there before the agent. It goes away empty, so a new one can take
   * its address: see `taken_back.ts`.
   */
  async remove(slug: string): Promise<void> {
    if ((await this.current(slug)) === null) return;
    // GBrain removes the remarks of a page only when a save asks for it.
    await this.write(slug, TAKEN_BACK, { drop_timeline: true }).catch((problem: unknown) => {
      console.error(`The page ${slug} goes away, but its address is not free`, problem);
    });
    const present = await this.current(slug);
    if (present === null) return;
    await this.#ask('delete_page', {
      slug,
      expected_revision: present.revision,
      request_id: randomUUID(),
    });
  }
  /** Each remark that stood on these pages stands on a page that names its note. */
  async keep_remarks(
    before: readonly LearnedPage[],
    is_left_out: (remark: { readonly note: string; readonly words: string }) => boolean,
  ): Promise<void> {
    for (const page of before)
      for (let turn = 1; !(await this.#put_back(page, is_left_out)); turn++)
        if (turn === PUT_BACK_TURNS) throw new Error(`The page ${page.slug} changes all the time`);
  }
  /** False when another filing changed the page meanwhile. */
  async #put_back(
    { slug, content }: LearnedPage,
    is_left_out: (remark: { readonly note: string; readonly words: string }) => boolean,
  ): Promise<boolean> {
    // A page that is written now goes through the filter of today, so both sides do.
    const remarks = (content: string) => entries(clean_text(content)).filter(read_remark);
    const present = await this.current(slug);
    const is_changed = async () => (await this.current(slug))?.revision !== present?.revision;
    const there = new Set(remarks(present?.content ?? '').map(key_of));
    const lost: string[] = [];
    for (const line of remarks(content)) {
      if (there.has(key_of(line)) || is_left_out(read_remark(line)!)) continue;
      const pages = await this.read(await this.backlinks(read_remark(line)!.note));
      if (!pages.some((page) => remarks(page.content).some((one) => key_of(one) === key_of(line))))
        lost.push(line);
    }
    if (!lost.length) return true;
    if (await is_changed()) return false;
    console.warn('The memory put remarks back', lost.length);
    if (!present && !remarks(content).some((line) => is_left_out(read_remark(line)!))) {
      await this.bring_back(slug, content);
      return true;
    }
    // An agent wrote the top of a deleted page, and it can repeat what must stay out.
    const kept = present?.content ?? /^---\n[\s\S]*?\n---\n/.exec(content)?.[0] ?? '';
    const with_lost =
      kept.trimEnd() +
      (kept.includes(TIMELINE) ? '\n\n' : `\n\n${TIMELINE}\n\n`) +
      lost.join('\n\n') +
      '\n';
    try {
      await (present ? this.write(slug, with_lost, {}, present) : this.bring_back(slug, with_lost));
    } catch (error) {
      if (await is_changed()) return false;
      throw error;
    }
    return true;
  }
  /** GBrain keeps a deleted page for some days, and until then it refuses a new one in its place. */
  async bring_back(slug: string, content: string): Promise<void> {
    const deleted = (await this.current(slug)) === null && (await this.current(slug, true));
    if (deleted)
      await this.#ask('restore_page', {
        slug,
        expected_revision: deleted.revision,
        request_id: randomUUID(),
      });
    await this.write(slug, content);
  }
  async write(
    slug: string,
    content: string,
    more: { readonly content_origin?: 'tool_output'; readonly drop_timeline?: true } = {},
    /** The page that the content was made from. */
    from?: { readonly content: string; readonly revision: string },
  ): Promise<void> {
    const present = from ?? (await this.current(slug));
    if (present?.content === content) return;
    const page = {
      slug,
      content,
      ...more,
      request_id: randomUUID(),
      ...(present ? { expected_revision: present.revision } : {}),
    };
    // GBrain is slow at times. The same request again gives the answer of the first one.
    for (let ask = 1; ask < PENDING_ASKS; ask++) {
      const { is_error, text } = await this.#memory.use_for_learning('put_page', page);
      if (!is_error) return;
      if (!text.includes('write_pending')) break;
      await sleep(PENDING_WAIT_MS);
    }
    await this.#ask('put_page', page);
  }
  /** Raw data stays out of the search. */
  /** A reopened item can have earlier proposal files and extra conversation parts. */
  async clear_original(slug: string): Promise<void> {
    const rows = await this.#ask('get_raw_data', { slug });
    if (!Array.isArray(rows)) throw new Error('Missing original data list');
    for (const row of rows)
      if (
        is_record(row) &&
        typeof row.source === 'string' &&
        /^(conversation|proposal)-/.test(row.source)
      )
        await this.keep_original(slug, row.source, {});
  }
  /** The original goes first, because a retry skips a note that is gone. */
  async remove_note(slug: string): Promise<void> {
    if ((await this.current(slug)) === null) return;
    await this.clear_original(slug);
    await this.remove(slug);
  }
  /** The page keeps its text. A retry finds the file gone and the link still there. */
  async remove_file(path: string, files_folder: string): Promise<void> {
    await rm(join(files_folder, path), { force: true });
    const slug = dirname(path);
    const page = await this.current(slug);
    const link = `[Original](/files/memory/${path})`;
    if (page?.content.includes(link))
      await this.write(slug, page.content.replaceAll(link, FILE_REMOVED), {
        content_origin: 'tool_output',
      });
  }
  async keep_original(slug: string, source: string, data: Record<string, unknown>): Promise<void> {
    await this.#ask('put_raw_data', { slug, source, data });
  }
}
/** Sets plain fields at the top of a page, and leaves each other line as it is. */
export function with_fields(
  content: string,
  fields: Readonly<Record<string, string | number>>,
): string {
  const end = content.indexOf('\n---', 3);
  if (!content.startsWith('---\n') || end < 0) return content;
  const lines = content.slice(4, end).split('\n');
  for (const [name, value] of Object.entries(fields)) {
    const line = `${name}: ${JSON.stringify(value)}`;
    const at = lines.findIndex((one) => one.startsWith(`${name}:`));
    if (at < 0) lines.push(line);
    else lines[at] = line;
  }
  return `---\n${lines.join('\n')}${content.slice(end)}`;
}
/** The number in `last_said`, which an agent writes as a map or in one line. */
export function last_said_version(content: string): number | null {
  const found = /^last_said:(?:.*|(?:\n[ \t]+.*)+?)\bversion['"]?:\s*['"]?(\d+)/m.exec(content);
  return found ? Number(found[1]) : null;
}
export function field_number(content: string, name: string): number | null {
  const found = new RegExp(`^${name}:\\s*['"]?(\\d+)`, 'm').exec(content);
  return found ? Number(found[1]) : null;
}
export const above_timeline = (content: string) =>
  content
    .replace(/^---\n[\s\S]*?\n---\n/, '')
    .split(TIMELINE)[0]!
    .trim();
/** Notes of earlier versions turned the reading of facts off. Only the header changes. GBrain saves its own quotes. */
export const with_facts = (content: string) =>
  content.replace(/^---\n[\s\S]*?\n---\n/, (header) =>
    header.replace(/\nfacts_backstop: (["']?)off\1\n/, '\n'),
  );

import { randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { is_record } from '../../core/records.ts';
import type { MemoryService } from '../service.ts';

const LIST_SIZE = 100;
/** The weekly join keeps a copy of each page that went into another one here, with its old type. */
const JOINED = '/_merged/';
const PENDING_ASKS = 10;
const PENDING_WAIT_MS = 2000;
export interface LearnedPage {
  readonly slug: string;
  readonly content: string;
}
export type PageType = 'lesson' | 'taste';

/** The notes and all that comes from them. A page of the same name can be in a source outside. */
const SOURCE = 'default';
/** The pages that Panels itself reads and writes in GBrain, through its normal commands. */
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
  async #read(slug: string): Promise<{ content: string; revision: string } | null> {
    const { is_error, text } = await this.#memory.use_for_learning('get_page', {
      slug,
      source_id: SOURCE,
      include_content: true,
    });
    if (is_error) {
      if (text.includes('page_not_found')) return null;
      throw new Error(`GBrain refused get_page: ${text.slice(0, 1000)}`);
    }
    return JSON.parse(text) as { content: string; revision: string };
  }
  /** The newest first. */
  async list(type: PageType, folder: string, changed_after?: number): Promise<string[]> {
    const slugs: string[] = [];
    for (let offset = 0; ; offset += LIST_SIZE) {
      const answer = await this.#ask('list_pages', {
        type,
        source_id: SOURCE,
        slug_prefix: folder,
        limit: LIST_SIZE,
        offset,
        ...(changed_after === undefined
          ? {}
          : { updated_after: new Date(changed_after * 1000).toISOString() }),
      });
      const rows = Array.isArray(answer) ? (answer as unknown[]) : [];
      slugs.push(
        ...rows.flatMap((row) =>
          is_record(row) && typeof row.slug === 'string' && !row.slug.includes(JOINED)
            ? [row.slug]
            : [],
        ),
      );
      if (rows.length < LIST_SIZE) return slugs;
    }
  }
  async read(slugs: readonly string[]): Promise<LearnedPage[]> {
    const pages: LearnedPage[] = [];
    for (const slug of slugs) {
      const page = await this.#read(slug);
      if (page) pages.push({ slug, content: page.content });
    }
    return pages;
  }
  async write(slug: string, content: string): Promise<void> {
    const present = await this.#read(slug);
    if (present?.content === content) return;
    const page = {
      slug,
      content,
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
    .split('<!-- timeline -->')[0]!
    .trim();

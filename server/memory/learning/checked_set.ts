import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { PlannerError } from '../../core/contracts.ts';
import { is_record } from '../../core/records.ts';
import { clean_record, clean_text } from '../secrets.ts';
import type { LessonNotUsed } from '../contracts.ts';
import type { OwnWords } from './contracts.ts';
import { entries, native_page, read_remark } from './page_check.ts';
import { are_words_of } from './exact_words.ts';

export interface Item {
  kind: 'ticket' | 'day';
  subject_id: string;
  moment: string;
  note: string;
  own_words: OwnWords[];
  not_used: LessonNotUsed[];
}
interface Talk {
  note: string;
  source: string;
  data: Record<string, unknown>;
}
interface Link {
  from_page: string;
  to_page: string;
}
export const hash = (bytes: Buffer | string) => createHash('sha256').update(bytes).digest('hex');
function check(value: unknown): asserts value {
  if (!value)
    throw new PlannerError(
      'validation',
      'Check the files, counts, links and keys and passwords again.',
    );
}
function parse(text: string) {
  const value: unknown = JSON.parse(text);
  check(isDeepStrictEqual(clean_record(value), value));
  return value;
}
const unique = (values: string[]) => new Set(values).size === values.length;
const types: Record<string, string> = {
  sources: 'source',
  taste: 'taste',
  lessons: 'lesson',
  'how-we-work': 'way-of-working',
  'in-projects': 'project-lesson',
};
export function checked_set(input: unknown) {
  check(is_record(input));
  function bytes(name: string) {
    const value = (input as Record<string, unknown>)[name];
    check(typeof value === 'string');
    return Buffer.from(value, 'base64');
  }
  function text(b: Buffer, json = false) {
    const value = b.toString();
    check(b.equals(Buffer.from(value)) && (json || clean_text(value) === value));
    return value;
  }
  const manifest = bytes('manifest.json');
  const { files, counts: c } = parse(text(manifest)) as {
    files: { path: string; bytes: number; sha256: string; base_sha256?: string }[];
    counts: Record<string, number>;
  };
  check(
    Array.isArray(files) &&
      files.length === c.files &&
      Object.keys(input).length === files.length + 1 &&
      unique(files.map((f) => f.path)),
  );
  const bases = new Map<string, string>();
  const pages = new Map<string, string>(),
    items: Item[] = [];
  let talks: Talk[] = [],
    links: Link[] = [];
  for (const file of files) {
    const path = file.path,
      b = bytes(path);
    check(b.length === file.bytes && hash(b) === file.sha256);
    const content = text(b, /\.jsonl?$/.test(path));
    const lines = () => (content.trim() ? content.trimEnd().split('\n').map(parse) : []);
    if (/^pages\/(?:[a-z0-9_-]+\/)+[a-z0-9_-]+\.md$/.test(path)) {
      const slug = path.slice(6, -3);
      const type = /^type: ["']?([\w-]+)["']?\s*$/m.exec(content.split('\n---')[0]!)?.[1];
      check(
        !slug.includes('/_merged/') &&
          content.startsWith('---\n') &&
          type &&
          (native_page(slug)
            ? !Object.values(types).includes(type) || type === 'source'
            : type === types[slug.split('/')[0]!]),
      );
      if (file.base_sha256 !== undefined) {
        check(
          !slug.startsWith('sources/notes/') &&
            typeof file.base_sha256 === 'string' &&
            /^[a-f0-9]{64}$/.test(file.base_sha256),
        );
        bases.set(slug, file.base_sha256);
      }
      pages.set(slug, content);
    } else if (/^learning\/[^/]+\.json$/.test(path)) {
      const row = JSON.parse(content) as Item;
      check(
        typeof row.subject_id === 'string' &&
          /^[a-z0-9_-]+$/.test(row.subject_id) &&
          (row.kind === 'day'
            ? /^\d{4}-\d\d-\d\d$/.test(row.moment) &&
              new Date(row.moment).toISOString().startsWith(row.moment)
            : row.kind === 'ticket' && /^[1-9]\d{0,10}$/.test(String(row.moment))),
      );
      check(
        /^sources\/notes\/\d{4}-\d\d-\d\d-/.test(row.note) &&
          row.note.slice('sources/notes/0000-00-00-'.length) ===
            row.subject_id.replaceAll('_', '-'),
      );
      check(
        Array.isArray(row.own_words) &&
          row.own_words.every(
            (w) =>
              typeof w.text === 'string' &&
              Number.isSafeInteger(w.at) &&
              typeof w.answers === 'string' &&
              (typeof w.answered === 'string' || w.answered === null),
          ),
      );
      check(
        Array.isArray(row.not_used) &&
          row.not_used.every(
            (n) =>
              typeof n.title === 'string' &&
              typeof n.text === 'string' &&
              Array.isArray(n.said) &&
              n.said.every(
                (s) =>
                  typeof s.words === 'string' &&
                  (s.answered === null || typeof s.answered === 'string'),
              ) &&
              Number.isSafeInteger(n.stopped_at),
          ),
      );
      // A reply is context. Never redact or rewrite a quoted User message during import.
      const clean = clean_record(row);
      check(
        isDeepStrictEqual(
          row.own_words.map((w) => w.text),
          clean.own_words.map((w) => w.text),
        ) && isDeepStrictEqual(row.not_used, clean.not_used),
      );
      const { kind, subject_id, moment, note, own_words, not_used } = clean;
      items.push({ kind, subject_id, moment: String(moment), note, own_words, not_used });
    } else if (path === 'talks.jsonl') talks = lines() as Talk[];
    else if (path === 'links.jsonl') links = lines() as Link[];
    else if (path === 'usage.json') parse(content);
    else check(path === 'README.md');
  }
  const notes = new Map(items.map((item) => [item.note, item]));
  check(
    items.length > 0 &&
      items.length === c.learning &&
      items.length === c.notes &&
      notes.size === items.length &&
      pages.size - items.length === c.pages,
  );
  check(
    unique(
      items.map((i) => JSON.stringify([i.kind, i.subject_id, i.kind === 'day' ? i.moment : ''])),
    ) && items.every((i) => pages.has(i.note)),
  );
  check(
    talks.length === c.talks &&
      unique(talks.map((t) => JSON.stringify([t.note, t.source]))) &&
      new Set(talks.map((t) => t.note)).size === items.length &&
      talks.every(
        (t) => notes.has(t.note) && /^(conversation|proposal)-/.test(t.source) && is_record(t.data),
      ),
  );
  check(
    links.length === c.links &&
      unique(links.map((l) => JSON.stringify([l.from_page, l.to_page]))) &&
      links.every((l) => pages.has(l.from_page) && pages.has(l.to_page)),
  );
  for (const [slug, content] of pages) {
    if (slug.startsWith('sources/notes/')) {
      check(notes.has(slug));
      continue;
    }
    for (const line of entries(content)) {
      const remark = read_remark(line);
      if (remark) {
        check(links.some((l) => l.from_page === slug && l.to_page === remark.note));
        check(
          are_words_of(notes.get(remark.note)?.own_words.map((w) => w.text) ?? [], remark.words),
        );
      } else check(!/\[Source: User\b/i.test(line));
    }
  }
  return { digest: hash(manifest), bases, pages, items, talks, links };
}
export type CheckedSet = ReturnType<typeof checked_set>;

import { IS_TAKEN_BACK } from './taken_back.ts';
import { parse } from 'yaml';
import type { Database, ReadSql, TransactionSql } from '../../core/database/contracts.ts';
import { local_time } from '../night.ts';
import { entries, native_page, read_remark } from './page_check.ts';
import { TIMELINE } from './page_parts.ts';
import { type LearnedPages } from './pages.ts';
import { hash, type CheckedSet, type Item } from './checked_set.ts';

export interface Change {
  slug: string;
  before: string | null;
  revision: string | null;
  content: string;
  title: string;
  restore?: boolean;
  added?: string[];
  saved?: string;
  originals?: string;
}
export interface Plan {
  changes: Change[];
  items: Item[];
  talks: CheckedSet['talks'];
  links: CheckedSet['links'];
  requests?: string[];
  source?: {
    pages: [string, string][];
    bases: [string, string][];
    items: Item[];
    talks: CheckedSet['talks'];
    links: CheckedSet['links'];
  };
  summaries: string[];
  kept?: string[];
  rollback?: boolean;
  repairs?: Record<string, string[]>;
  repaired: string[];
  digest: string;
  report: string;
  since: number;
  skipped: Record<string, string>;
}
function reason(sql: ReadSql, i: Item) {
  if (
    sql.get(
      `SELECT 1 FROM learning_work WHERE note=? OR (kind=? AND subject_id=? AND (kind='ticket' OR moment=?))`,
      [i.note, i.kind, i.subject_id, i.moment],
    ) ||
    sql.get('SELECT 1 FROM learning_notes WHERE note=?', [i.note])
  )
    return 'known';
  if (
    i.kind === 'ticket' &&
    sql.get('SELECT 1 FROM tickets WHERE id=? AND (done_at IS NULL OR done_at<>?)', [
      i.subject_id,
      Number(i.moment),
    ])
  )
    return 'reopened';
  return null;
}
export async function each<T>(items: T[], run: (item: T) => Promise<void>) {
  for (let n = 0; n < items.length; n += 6) {
    const results = await Promise.allSettled(items.slice(n, n + 6).map(run));
    for (const r of results) if (r.status === 'rejected') throw r.reason;
  }
}
export async function plan_import(
  set: CheckedSet,
  pages: LearnedPages,
  {
    database,
    limit,
    zone,
    signal,
  }: { database: Database; limit: number; zone: string; signal: AbortSignal },
) {
  // A removed load authorizes only the remarks it actually withdrew, for the same set.
  const rows = database.read((sql) =>
    sql.all<{ repairs: string | null; repaired: string }>(
      `SELECT json_extract(plan,'$.repairs') repairs,json_extract(plan,'$.repaired') repaired
    FROM memory_imports WHERE json_extract(summary,'$.state') IN ('added','removed') AND json_extract(plan,'$.digest')=? ORDER BY rowid`,
      [set.digest],
    ),
  );
  const repairs: Record<string, string[]> = {};
  for (const row of rows) {
    const filled = new Set<string>(JSON.parse(row.repaired));
    if (filled.size)
      for (const slug of Object.keys(repairs))
        repairs[slug] = repairs[slug]!.filter((note) => !filled.has(note));
    if (row.repairs)
      for (const [slug, notes] of Object.entries(
        JSON.parse(row.repairs) as Record<string, string[]>,
      )) {
        (repairs[slug] ??= []).push(...notes);
      }
  }
  const skipped: Record<string, string> = {};
  const live = new Map<string, Awaited<ReturnType<LearnedPages['current']>>>();
  const day = local_time(new Date(limit * 1000), zone).date;
  for (const i of set.items) {
    const why =
      database.read((sql) => reason(sql, i)) ??
      ((i.kind === 'day' ? i.moment >= day : Number(i.moment) >= limit) ? 'normal filing' : null);
    if (why) skipped[i.note] = why;
  }
  const withdrawn = new Set<string>();
  const retained = new Set(Object.values(repairs).flat());
  const reusable = new Set<string>();
  for (const i of set.items) {
    signal.throwIfAborted();
    if (
      retained.has(i.note) &&
      skipped[i.note] === 'known' &&
      database.read((sql) => unchanged(sql, i)) &&
      (await pages.current(i.note))
    )
      reusable.add(i.note);
  }
  const hasWork = set.items.some((i) => !skipped[i.note]);
  const itemsToCheck = [...set.pages.keys()].filter(
    (slug) =>
      !skipped[slug] && (set.bases.has(slug) || hasWork || (reusable.size && repairs[slug])),
  );
  await each(itemsToCheck, async (slug) => {
    signal.throwIfAborted();
    const current = await pages.current(slug);
    live.set(slug, current);
    if (current && slug.startsWith('sources/notes/')) skipped[slug] = 'known';
    if (!current) {
      const deleted = await pages.current(slug, true);
      if (deleted && IS_TAKEN_BACK.test(deleted.content)) withdrawn.add(slug);
      else if (deleted) skipped[slug] = 'deleted';
    }
  });
  // A deleted destination blocks only the pieces whose own remarks need it.
  for (const [slug, content] of set.pages) {
    if (skipped[slug] !== 'deleted' || slug.startsWith('sources/notes/')) continue;
    for (const line of entries(content)) {
      const r = read_remark(line);
      if (r && (!skipped[r.note] || reusable.has(r.note))) {
        skipped[r.note] = 'deleted destination';
        reusable.delete(r.note);
      }
    }
  }
  const repaired = new Set<string>();
  const items = set.items.filter((i) => !skipped[i.note]);
  const changes: Change[] = [],
    summaries: string[] = [];
  for (const [slug, content] of set.pages) {
    if (skipped[slug] || !live.has(slug)) continue;
    const old = live.get(slug);
    let next = content;
    const added = new Set<string>();
    if (slug.startsWith('sources/notes/')) {
      // Older exports disabled fact extraction. Only the checked note header changes on import.
      next = content.replace(/^---\n[\s\S]*?\n---\n/, (header) =>
        header.replace('\nfacts_backstop: "off"\n', '\n'),
      );
    } else {
      const base = set.bases.get(slug);
      const full = old && base === hash(old.content);
      const previous = entries(old?.content ?? '').filter(read_remark);
      const missing: string[] = [];
      const [above, ...below] = content.split(TIMELINE);
      const parts = below.join(TIMELINE).split(/\n\s*\n|\n(?=[-*#] ?)/);
      const timeline = parts.filter((line) => {
        const r = read_remark(line.trim().replace(/\s+/g, ' '));
        if (!r) return true;
        const j = previous.findIndex((one) => {
          const p = read_remark(one)!;
          return p.note === r.note && p.words === r.words;
        });
        if (j >= 0) {
          previous.splice(j, 1);
          return true;
        }
        if (skipped[r.note]) {
          if (!reusable.has(r.note) || !repairs[slug]?.includes(r.note)) return false;
          repaired.add(r.note);
        }
        added.add(r.note);
        missing.push(line.trim());
        return true;
      });
      if (native_page(slug) || !content.includes(TIMELINE)) {
        const sources = set.links.filter(
          (l) =>
            l.from_page === slug &&
            l.to_page.startsWith('sources/notes/') &&
            content.includes('[[' + l.to_page + ']]'),
        );
        if (sources.some((l) => skipped[l.to_page])) continue;
        for (const link of sources) added.add(link.to_page);
      }
      if (!old && !added.size) continue;
      if (old && !full) {
        if ((missing.length || base) && old.content !== content) summaries.push(slug);
        if (!missing.length) continue;
        next = append(old.content, missing);
      } else {
        const filtered = timeline.join('\n\n').trim();
        next =
          timeline.length === parts.length && !previous.length
            ? content
            : append(above!.trimEnd(), [filtered, ...previous]);
        if (old?.content.trim() === next.trim()) continue;
      }
    }
    changes.push({
      slug,
      title: page_title(next),
      added: [...added],
      restore: withdrawn.has(slug),
      before: old?.content ?? null,
      revision: old?.revision ?? null,
      content: next,
    });
  }
  const talks = set.talks.filter((t) => !skipped[t.note]);
  const bySlug = new Map(changes.map((c) => [c.slug, c.content]));
  const links = set.links.filter(
    (l) =>
      bySlug.get(l.from_page)?.includes('[[' + l.to_page + ']]') &&
      (bySlug.has(l.to_page) || repaired.has(l.to_page)),
  );
  for (const note of repaired) delete skipped[note];
  return { changes, items, talks, links, skipped, summaries, repaired: [...repaired] };
}
function append(text: string, lines: string[]) {
  return (
    text.trimEnd() +
    (text.includes(TIMELINE) ? '' : '\n\n' + TIMELINE) +
    '\n\n' +
    lines.join('\n') +
    '\n'
  );
}
export function page_title(content: string) {
  const header = /^---\r?\n([\s\S]*?)\r?\n---/u.exec(content)?.[1];
  if (header) {
    try {
      const title: unknown = parse(header)?.title;
      if (typeof title === 'string' && title.trim()) return title.trim();
    } catch {
      // A damaged title must not block recovery.
    }
  }
  return 'Untitled page';
}
export function unchanged(sql: ReadSql, i: Item) {
  return sql.get(
    `SELECT 1 FROM learning_work w JOIN learning_notes n ON w.note=n.note
 WHERE w.kind=? AND w.subject_id=? AND w.moment=? AND w.note=? AND state='done' AND n.own_words=? AND n.not_used=?
 AND NOT EXISTS(SELECT 1 FROM learning_work a WHERE a.kind=w.kind AND a.subject_id=w.subject_id AND a.moment<>w.moment AND w.kind='ticket')`,
    [
      i.kind,
      i.subject_id,
      i.moment,
      i.note,
      JSON.stringify(i.own_words),
      JSON.stringify(i.not_used),
    ],
  );
}
export function finish(tx: TransactionSql, plan: Plan, undo: boolean, kept: Set<string>) {
  for (const i of plan.items) {
    if (kept.has(i.note)) continue;
    if (undo) {
      if (!unchanged(tx, i)) throw Error('The saved work changed.');
      tx.run('DELETE FROM learning_notes WHERE note=?', [i.note]);
      tx.run('DELETE FROM learning_work WHERE kind=? AND subject_id=? AND moment=? AND note=?', [
        i.kind,
        i.subject_id,
        i.moment,
        i.note,
      ]);
    } else {
      // A restore uses the filing time. The original boundary stays in moment.
      const at = Math.floor(Date.now() / 1000);
      tx.run(
        "INSERT INTO learning_work(kind,subject_id,moment,state,created_at,updated_at,note) VALUES(?,?,?,'done',?,?,?)",
        [i.kind, i.subject_id, i.moment, at, at, i.note],
      );
      tx.run('INSERT INTO learning_notes(note,own_words,not_used) VALUES(?,?,?)', [
        i.note,
        JSON.stringify(i.own_words),
        JSON.stringify(i.not_used),
      ]);
    }
  }
}

import type { ReadSql, TransactionSql } from '../../core/database/contracts.ts';
import { local_time } from '../night.ts';
import { entries, read_remark } from './page_check.ts';
import { TIMELINE } from './page_parts.ts';
import { type LearnedPages } from './pages.ts';
import type { CheckedSet, Item } from './checked_set.ts';

export interface Change {
  slug: string;
  before: string | null;
  revision: string | null;
  content: string;
  saved?: string;
  originals?: string;
}
export interface Plan {
  changes: Change[];
  items: Item[];
  talks: CheckedSet['talks'];
  links: CheckedSet['links'];
  requests?: string[];
  digest: string;
  report: string;
  since: number;
  skipped: Record<string, string>;
}
export function reason(sql: ReadSql, i: Item) {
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
  limit: number,
  zone: string,
  known: (item: Item) => string | null,
) {
  const skipped: Record<string, string> = {};
  const live = new Map<string, Awaited<ReturnType<LearnedPages['current']>>>();
  const day = local_time(new Date(limit * 1000), zone).date;
  for (const i of set.items) {
    const why =
      known(i) ??
      ((i.kind === 'day' ? i.moment >= day : Number(i.moment) >= limit) ? 'normal filing' : null);
    if (why) skipped[i.note] = why;
  }
  if (set.items.some((i) => !skipped[i.note])) {
    await each([...set.pages.keys()], async (slug) => {
      const page = await pages.current(slug, true);
      live.set(slug, page);
      if (page && slug.startsWith('sources/')) skipped[slug] ??= 'known';
      else if (page && !(await pages.current(slug))) skipped[slug] = 'deleted';
    });
  }
  // Without a base version, only dated remarks can safely enter an existing page.
  // Never copy a shared summary that describes a skipped item.
  const refs = new Map<string, Set<string>>();
  for (const [slug, content] of set.pages) {
    const notes = new Set<string>();
    for (const line of entries(content)) {
      const remark = read_remark(line);
      if (remark) notes.add(remark.note);
    }
    for (const link of set.links)
      if (link.from_page === slug && link.to_page.startsWith('sources/')) notes.add(link.to_page);
    refs.set(slug, notes);
  }
  let more = true;
  while (more) {
    more = false;
    for (const [slug, notes] of refs) {
      if (!skipped[slug] && (live.get(slug) || ![...notes].some((n) => skipped[n]))) continue;
      for (const n of notes)
        if (!skipped[n]) {
          skipped[n] = 'shared page';
          more = true;
        }
    }
  }
  const items = set.items.filter((i) => !skipped[i.note]);
  const changes: Change[] = [];
  for (const [slug, content] of set.pages) {
    if (!items.length || skipped[slug]) continue;
    const old = live.get(slug);
    const notes = refs.get(slug)!;
    if (!slug.startsWith('sources/') && notes.size && ![...notes].some((n) => !skipped[n]))
      continue;
    let next = content;
    if (old) {
      const previous = entries(old.content).map(read_remark);
      const missing = entries(content).filter((line) => {
        const r = read_remark(line);
        if (!r || skipped[r.note]) return false;
        const j = previous.findIndex((p) => p?.note === r.note && p.words === r.words);
        if (j < 0) return true;
        previous.splice(j, 1);
        return false;
      });
      if (!missing.length) continue;
      next =
        old.content.trimEnd() +
        (old.content.includes(TIMELINE) ? '' : '\n\n' + TIMELINE) +
        '\n\n' +
        missing.join('\n') +
        '\n';
    }
    changes.push({
      slug,
      before: old?.content ?? null,
      revision: old?.revision ?? null,
      content: next,
    });
  }
  const talks = set.talks.filter((t) => !skipped[t.note]);
  const links = set.links.filter(
    (l) =>
      changes.some((c) => c.slug === l.from_page && c.content.includes('[[' + l.to_page + ']]')) &&
      !skipped[l.to_page],
  );
  return { changes, items, talks, links, skipped };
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
      const at =
        i.kind === 'ticket' ? Number(i.moment) : Date.parse(i.moment + 'T23:59:59Z') / 1000;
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

import { randomUUID } from 'node:crypto';
import { setTimeout as wait } from 'node:timers/promises';
import { PlannerError, type Principal } from '../../core/contracts.ts';
import type { Database, TransactionSql } from '../../core/database/contracts.ts';
import { is_record } from '../../core/records.ts';
import type { PastLoad } from '../contracts.ts';
import type { MemoryService } from '../service.ts';
import { local_time } from '../night.ts';
import { checked_set, hash } from './checked_set.ts';
import { each, finish, plan_import, reason, unchanged, type Plan } from './import_plan.ts';
import { LearnedPages } from './pages.ts';
import { entries, read_remark } from './page_check.ts';
import type { Learning } from './learning.ts';

interface Options {
  database: Database;
  memory: MemoryService;
  learning: Pick<Learning, 'drain' | 'imported'>;
  backup(): Promise<void>;
  exclusive(work: () => Promise<void>): Promise<void>;
  extract(): Promise<void>;
  announce(): void;
}
function require_that(ok: unknown, message = 'The memory is busy. Try again later.'): asserts ok {
  if (!ok) throw new PlannerError('validation', message);
}
const running = (s: PastLoad) => s.state === 'adding' || s.state === 'removing';
const save = (tx: TransactionSql, s: PastLoad, p: Plan) =>
  tx.run('INSERT OR REPLACE INTO memory_imports(id,summary,plan) VALUES(?,?,?)', [
    s.id,
    JSON.stringify(s),
    JSON.stringify(p),
  ]);
export class PastWork {
  readonly #o: Options;
  readonly #pages: LearnedPages;
  #job: Promise<void> | null = null;
  #busy: string | null = null;
  #failed = false;
  constructor(options: Options) {
    this.#o = options;
    this.#pages = new LearnedPages(options.memory);
  }
  view(): PastLoad[] {
    return this.#o.database
      .read((sql) =>
        sql.all<{ summary: string }>('SELECT summary FROM memory_imports ORDER BY rowid DESC'),
      )
      .map((row) => {
        const s = JSON.parse(row.summary) as PastLoad;
        return {
          ...s,
          ...(this.#busy === s.id && !this.#failed
            ? {
                state:
                  s.state === 'added' || s.state === 'removing'
                    ? ('removing' as const)
                    : ('adding' as const),
              }
            : {}),
          failed: this.#busy === s.id && this.#failed,
        };
      });
  }
  report(actor: Principal, id: string) {
    if (actor.kind !== 'manager' && actor.kind !== 'chief' && actor.kind !== 'owner')
      throw new PlannerError(
        'agent_forbidden',
        'Only the User, a Manager or The Boss can read the report.',
      );
    const row = this.#o.database.read((sql) =>
      sql.get<{ plan: string; summary: string }>(
        'SELECT plan,summary FROM memory_imports WHERE id=?',
        [id],
      ),
    );
    require_that(row, 'No such load.');
    const { items, changes, report, digest, skipped } = JSON.parse(row.plan) as Plan;
    return {
      summary: JSON.parse(row.summary),
      report,
      digest,
      skipped,
      work: items.map((i) => i.note),
      pages: changes.map((c) => c.slug),
    };
  }
  async preview(actor: Principal, input: unknown) {
    const { database, memory } = this.#o;
    require_that(is_record(input) && memory.ready && !memory.importing && memory.import_limit);
    const confirm = input.digest !== undefined || input.report !== undefined;
    if (confirm && actor.kind !== 'manager' && actor.kind !== 'chief')
      throw new PlannerError(
        'agent_forbidden',
        'Only a Manager or The Boss can confirm the check.',
      );
    let set;
    try {
      set = checked_set(input.files);
    } catch {
      throw new PlannerError(
        'validation',
        'Check the files, counts, links and private words again.',
      );
    }
    if (confirm)
      require_that(
        input.digest === set.digest &&
          typeof input.report === 'string' &&
          /^\/files\/(?:chief|(?:tickets|managers)\/[\w-]+\/artifacts)\/[\w./-]+$/.test(
            input.report,
          ) &&
          !input.report.includes('..'),
        'Give the checked SHA-256 and a link to the private check report.',
      );
    const { time_zone } = memory.ready;
    const plan = await plan_import(set, this.#pages, memory.import_limit, time_zone, (i) =>
      database.read((sql) => reason(sql, i)),
    );
    const dates = plan.items
      .map((i) =>
        i.kind === 'day' ? i.moment : local_time(new Date(Number(i.moment) * 1000), time_zone).date,
      )
      .sort();
    const already = set.items.filter((item) => plan.skipped[item.note] === 'known').length;
    const summary: PastLoad = {
      id: randomUUID(),
      state: 'ready',
      items: dates.length,
      pages: plan.changes.length - dates.length,
      from: dates[0] ?? '',
      until: dates.at(-1) ?? '',
      already,
      deferred: set.items.length - dates.length - already,
      kept: [],
      checked_by:
        actor.kind === 'chief'
          ? 'The Boss'
          : (database.read(
              (sql) =>
                sql.get<{ name: string }>('SELECT title AS name FROM managers WHERE id=?', [
                  actor.id,
                ])?.name,
            ) ?? 'Manager'),
      checked_at: Date.now(),
    };
    if (confirm && dates.length) {
      const report = String(input.report);
      database.write((tx) => save(tx, summary, { ...plan, report, digest: set.digest, since: 0 }));
      this.#o.announce();
    }
    return {
      id: confirm && dates.length ? summary.id : null,
      digest: set.digest,
      pages: summary.pages,
      items: dates.length,
      from: summary.from,
      until: summary.until,
      skipped: plan.skipped,
      confirmed: confirm,
    };
  }
  resume() {
    const s = this.view().find(running);
    if (s) this.#start(s);
  }
  decide(actor: Principal, id: string, action: string) {
    if (actor.kind !== 'owner')
      throw new PlannerError('agent_forbidden', 'Only the User can do this.');
    const s = this.view().find((row) => row.id === id);
    require_that(
      s && !this.#job && this.#o.memory.ready && (!this.#o.memory.importing || this.#busy === id),
    );
    require_that(
      (s.state === 'ready' && action === 'add') ||
        (s.state === 'added' && action === 'undo') ||
        (running(s) && action === 'retry'),
    );
    this.#start(s);
  }
  async settled() {
    await this.#job;
  }
  #start(s: PastLoad) {
    const { memory, announce } = this.#o;
    this.#busy = s.id;
    memory.importing = true;
    this.#failed = false;
    this.#job = this.#apply(s)
      .catch(() => {
        this.#failed = true;
      })
      .finally(() => {
        this.#job = null;
        if (!this.#failed || !running(s)) {
          memory.importing = false;
          if (!this.#failed) this.#busy = null;
        }
        announce();
      });
    announce();
  }
  async #apply(s: PastLoad) {
    const { memory, database, learning, backup, exclusive, extract } = this.#o;
    await memory.settled();
    await learning.drain();
    require_that(memory.ready);
    const plan = JSON.parse(
      database.read((sql) =>
        sql.get<{ plan: string }>('SELECT plan FROM memory_imports WHERE id=?', [s.id]),
      )!.plan,
    ) as Plan;
    if (s.state === 'ready') {
      let stale = plan.items.some((i) => database.read((sql) => reason(sql, i)));
      await each(plan.changes, async (c) => {
        if (((await this.#pages.current(c.slug, true))?.revision ?? null) !== c.revision)
          stale = true;
      });
      if (stale) {
        s.state = 'stale';
        database.write((tx) => save(tx, s, plan));
        return;
      }
      await backup();
    }
    await exclusive(async () => {
      if (s.state === 'ready' && plan.items.some((i) => database.read((sql) => reason(sql, i)))) {
        s.state = 'stale';
        database.write((tx) => save(tx, s, plan));
        return;
      }
      if (!running(s)) {
        if (s.state === 'added') s.kept = await this.#keep(plan);
        plan.since = Math.floor(Date.now() / 1000);
        plan.requests = Array.from({ length: Math.ceil(plan.changes.length / 40) }, () =>
          randomUUID(),
        );
        s.state = s.state === 'added' ? 'removing' : 'adding';
        database.write((tx) => save(tx, s, plan));
      }
      const undo = s.state === 'removing',
        kept = new Set(s.kept);
      if (undo) {
        await each(
          plan.changes.filter((c) => !kept.has(c.slug)),
          async (c) => {
            if (c.before !== null)
              await this.#pages.write(c.slug, c.before, { drop_timeline: true });
            else if (await this.#pages.current(c.slug)) {
              if (c.slug.startsWith('sources/')) await this.#pages.clear_original(c.slug);
              await this.#pages.remove(c.slug);
            }
          },
        );
      } else {
        await this.#write(plan);
      }
      await extract();
      if (!undo) await this.#verify(plan);
      await learning.imported(plan.since);
      const done: PastLoad = { ...s, state: undo ? 'removed' : 'added' };
      database.write((tx) => {
        finish(tx, plan, undo, kept);
        save(tx, done, {
          ...plan,
          talks: [],
          changes: undo ? [] : plan.changes.map((c) => ({ ...c, content: '' })),
          items: undo ? [] : plan.items,
        });
      });
    });
  }
  async #write(p: Plan) {
    for (let start = 0; start < p.changes.length; start += 40) {
      const batch = p.changes.slice(start, start + 40);
      // Reuse the same request after a crash, even if GBrain normalized the saved Markdown.
      const pages = batch.map((c) => ({
        slug: c.slug,
        content: c.content,
        ...(c.revision ? { expected_revision: c.revision } : {}),
      }));
      const request_id = p.requests![start / 40]!;
      for (let n = 0; ; n++) {
        const answer = await this.#o.memory.use_for_learning(
          'put_pages',
          n ? { request_id } : { request_id, pages },
        );
        require_that(!answer.is_error);
        const { state } = JSON.parse(answer.text);
        if (state === 'committed') break;
        require_that(state === 'pending' && n < 180);
        await wait(1000);
      }
    }
    await each(p.talks, (t) => this.#pages.keep_original(t.note, t.source, t.data));
  }
  async #verify(p: Plan) {
    await each(p.changes, async (c) => {
      const page = await this.#pages.current(c.slug);
      require_that(page);
      const lines = entries(page.content);
      require_that(
        lines.filter(read_remark).length === entries(c.content).filter(read_remark).length,
      );
      for (const line of entries(c.content))
        if (read_remark(line)) {
          const n = lines.indexOf(line);
          require_that(n >= 0);
          lines.splice(n, 1);
        }
      c.saved = page.revision;
      if (c.slug.startsWith('sources/')) {
        const rows = await this.#pages.originals(c.slug);
        require_that(
          p.talks
            .filter((t) => t.note === c.slug)
            .every((t) => rows.some((r) => r.source === t.source)),
        );
        c.originals = hash(JSON.stringify(rows));
      }
    });
    await each([...new Set(p.links.map((l) => l.to_page))], async (target) => {
      const from = await this.#pages.backlinks(target);
      require_that(p.links.every((l) => l.to_page !== target || from.includes(l.from_page)));
    });
  }
  async #keep(plan: Plan) {
    const kept = new Set<string>(),
      all = new Set(plan.changes.map((c) => c.slug));
    const edges = plan.links.slice();
    for (const i of plan.items)
      if (!this.#o.database.read((sql) => unchanged(sql, i))) kept.add(i.note);
    await each(plan.changes, async (c) => {
      const current = await this.#pages.current(c.slug);
      if (!current) {
        kept.add(c.slug);
        return;
      }
      if (
        current.revision !== c.saved ||
        (c.originals && hash(JSON.stringify(await this.#pages.originals(c.slug))) !== c.originals)
      )
        kept.add(c.slug);
      if (c.before === null)
        for (const from of await this.#pages.backlinks(c.slug)) {
          if (!all.has(from)) kept.add(c.slug);
          else edges.push({ from_page: from, to_page: c.slug });
        }
    });
    // Keep the sources and targets of retained work, including a joined lesson.
    for (let size = -1; size !== kept.size;) {
      size = kept.size;
      for (const { from_page: a, to_page: b } of edges)
        if (kept.has(a) || kept.has(b)) {
          if (all.has(a)) kept.add(a);
          if (all.has(b)) kept.add(b);
        }
    }
    return [...kept];
  }
}

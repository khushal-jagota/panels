import { randomUUID } from 'node:crypto';
import { setTimeout as wait } from 'node:timers/promises';
import { PlannerError, type Principal } from '../../core/contracts.ts';
import type { Database, TransactionSql } from '../../core/database/contracts.ts';
import { is_record } from '../../core/records.ts';
import type { PastLoad } from '../contracts.ts';
import type { MemoryService } from '../service.ts';
import { local_time } from '../night.ts';
import { checked_set, hash, type CheckedSet } from './checked_set.ts';
import { each, finish, page_title, plan_import, unchanged, type Plan } from './import_plan.ts';
import { LearnedPages } from './pages.ts';
import { entries, native_page, read_remark } from './page_check.ts';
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
function totals(set: CheckedSet, plan: Pick<Plan, 'items' | 'changes' | 'skipped'>, zone: string) {
  const active = set.items.filter((i) => !plan.skipped[i.note]);
  const items = active.length;
  const dates = (items ? active : set.items)
    .map((i) =>
      i.kind === 'day' ? i.moment : local_time(new Date(Number(i.moment) * 1000), zone).date,
    )
    .sort();
  const already = set.items.filter((item) => plan.skipped[item.note] === 'known').length;
  return {
    items,
    pages: plan.changes.length - plan.items.length,
    from: dates[0]!,
    until: dates.at(-1)!,
    already,
    deferred: set.items.length - items - already,
  };
}
export class PastWork {
  readonly #o: Options;
  readonly #pages: LearnedPages;
  #job: Promise<void> | null = null;
  #busy: string | null = null;
  #preparing: 'adding' | 'removing' | null = null;
  #failed = false;
  #closed = false;
  #stop = new AbortController();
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
    const { items, changes, report, digest, skipped, summaries, source, repaired } = JSON.parse(
      row.plan,
    ) as Plan;
    return {
      summary: JSON.parse(row.summary),
      report,
      digest,
      skipped,
      'summary to look at': summaries,
      work: source
        ? source.items.filter((i) => !skipped[i.note]).map((i) => i.note)
        : [...items.map((i) => i.note), ...repaired],
      pages: changes.map((c) => c.slug),
    };
  }
  #plan(set: CheckedSet, limit: number, zone: string) {
    const { database } = this.#o;
    return plan_import(set, this.#pages, { database, limit, zone, signal: this.#stop.signal });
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
    const plan = await this.#plan(set, memory.import_limit, time_zone);
    const summary: PastLoad = {
      id: randomUUID(),
      state: 'ready',
      ...totals(set, plan, time_zone),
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
    const useful = plan.changes.length > 0 || summary.deferred > 0;
    if (!plan.changes.length) summary.state = 'empty';
    if (confirm && useful) {
      const report = String(input.report);
      database.write((tx) =>
        save(tx, summary, {
          ...plan,
          changes: plan.changes.map((c) => ({ ...c, content: '', before: null })),
          items: [],
          talks: [],
          links: [],
          source: { ...set, pages: [...set.pages], bases: [...set.bases] },
          report,
          digest: set.digest,
          since: 0,
        }),
      );
      this.#o.announce();
    }
    return {
      id: confirm && useful ? summary.id : null,
      digest: set.digest,
      pages: summary.pages,
      items: summary.items,
      deferred: summary.deferred,
      from: summary.from,
      until: summary.until,
      skipped: plan.skipped,
      'summary to look at': plan.summaries,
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
      s &&
        !this.#closed &&
        !this.#job &&
        this.#o.memory.ready &&
        (!this.#o.memory.importing || this.#busy === id),
    );
    require_that(
      (s.state === 'ready' && action === 'add') ||
        (s.state === 'added' && action === 'undo') ||
        (running(s) && action === 'retry'),
    );
    this.#start(s);
  }
  stop() {
    this.#closed = true;
    this.#pause();
  }
  #pause() {
    this.#stop.abort();
    // A shutdown can arrive while filing drains or the backup runs.
    if (!this.#preparing || !this.#busy) return;
    const state = this.#preparing,
      id = this.#busy;
    this.#o.database.write((tx) =>
      tx.run("UPDATE memory_imports SET summary=json_set(summary,'$.state',?) WHERE id=?", [
        state,
        id,
      ]),
    );
  }
  async #each<T>(items: T[], run: (item: T) => Promise<void>) {
    await each(items, async (item) => {
      this.#stop.signal.throwIfAborted();
      await run(item);
    });
  }
  async settled() {
    await this.#job;
  }
  #start(s: PastLoad) {
    const { memory, announce } = this.#o;
    this.#stop = new AbortController();
    memory.pause_import = () => this.#pause();
    this.#busy = s.id;
    this.#preparing = running(s) ? null : s.state === 'ready' ? 'adding' : 'removing';
    memory.importing = true;
    this.#failed = false;
    memory.import_read_only = false;
    this.#job = this.#apply(s)
      .catch(() => {
        if (this.#closed) return;
        this.#failed = true;
        memory.import_read_only = running(s) || this.#stop.signal.aborted;
      })
      .finally(() => {
        delete memory.pause_import;
        this.#job = null;
        this.#preparing = null;
        memory.importing = memory.import_read_only;
        if (!this.#failed) this.#busy = null;
        announce();
      });
    announce();
  }
  async #apply(s: PastLoad) {
    const { memory, database, learning, backup, exclusive } = this.#o;
    const signal = this.#stop.signal;
    await memory.settled();
    signal.throwIfAborted();
    await learning.drain();
    signal.throwIfAborted();
    require_that(memory.ready && memory.import_limit);
    const plan = JSON.parse(
      database.read((sql) =>
        sql.get<{ plan: string }>('SELECT plan FROM memory_imports WHERE id=?', [s.id]),
      )!.plan,
    ) as Plan;
    const save_state = () => database.write((tx) => save(tx, s, plan));
    // A second crash during preparation must leave the saved operation resumable.
    const prepare_add = s.state === 'ready' || (s.state === 'adding' && !!plan.source);
    const prepare_removal =
      s.state === 'added' || (s.state === 'removing' && !plan.kept && !plan.rollback);
    if (prepare_add) {
      const source = plan.source!;
      const zone = memory.ready.time_zone;
      const set = {
        ...source,
        digest: plan.digest,
        pages: new Map(source.pages),
        bases: new Map(source.bases),
      };
      const fresh = await this.#plan(set, memory.import_limit, zone);
      signal.throwIfAborted();
      Object.assign(plan, fresh);
      delete plan.source;
      Object.assign(s, totals(set, plan, zone));
      if (!plan.changes.length) {
        this.#preparing = null;
        s.state = 'empty';
        save_state();
        return;
      }
      await backup();
    }
    await exclusive(async () => {
      signal.throwIfAborted();
      if (prepare_add || prepare_removal) {
        if (prepare_removal) {
          plan.kept = await this.#keep(plan);
          signal.throwIfAborted();
          // Keep the address of each withdrawn remark whose note remains.
          plan.repairs = {};
          const kept = new Set(plan.kept);
          for (const c of plan.changes) {
            if (kept.has(c.slug)) continue;
            const notes = c.added?.filter((note) => kept.has(note) || plan.repaired.includes(note));
            if (notes?.length) plan.repairs[c.slug] = notes;
          }
          s.kept = plan.changes.filter((c) => plan.kept!.includes(c.slug)).map((c) => c.title);
        }
        plan.since = Math.floor(Date.now() / 1000);
        plan.requests = Array.from({ length: Math.ceil(plan.changes.length / 40) }, () =>
          randomUUID(),
        );
        s.state = prepare_removal ? 'removing' : 'adding';
        save_state();
        this.#preparing = null;
      }
      if (s.state === 'adding') {
        for (let attempt = 0; attempt < 2; attempt++) {
          try {
            await this.#write(plan);
            signal.throwIfAborted();
            await this.#o.extract();
            await this.#verify(plan);
            signal.throwIfAborted();
            await learning.imported(plan.since);
            signal.throwIfAborted();
            this.#commit(s, plan, false);
            return;
          } catch {
            signal.throwIfAborted();
            if (attempt === 0) continue;
            plan.rollback = true;
            s.state = 'removing';
            save_state();
          }
        }
      }
      await this.#reverse(plan);
      signal.throwIfAborted();
      if (!plan.rollback)
        s.stages_without_lessons = await learning.imported(
          plan.since,
          plan.changes
            .filter((c) => c.before === null && !plan.kept?.includes(c.slug))
            .map((c) => c.slug),
        );
      signal.throwIfAborted();
      this.#commit(s, plan, true);
    });
  }
  #commit(s: PastLoad, plan: Plan, undo: boolean) {
    const state = plan.rollback ? 'reversed' : undo ? 'removed' : 'added';
    this.#o.database.write((tx) => {
      if (!plan.rollback) finish(tx, plan, undo, new Set(plan.kept));
      save(
        tx,
        { ...s, state, failed: false },
        {
          ...plan,
          talks: [],
          changes: undo ? [] : plan.changes.map((c) => ({ ...c, content: '' })),
          items: undo ? [] : plan.items,
        },
      );
    });
  }
  async #reverse(plan: Plan) {
    const kept = new Set(plan.kept);
    const undo = plan.changes.filter((c) => !kept.has(c.slug));
    await this.#each(undo, async (c) => {
      if (c.before !== null) {
        const current = await this.#pages.current(c.slug);
        if (current && current.revision !== c.revision)
          await this.#pages.write(c.slug, c.before, { drop_timeline: true });
      } else if (await this.#pages.current(c.slug)) {
        if (c.slug.startsWith('sources/notes/')) await this.#pages.clear_original(c.slug);
        await this.#pages.remove(c.slug);
      }
    });
    this.#stop.signal.throwIfAborted();
    await this.#o.extract();
  }
  async #write(p: Plan) {
    for (let start = 0; start < p.changes.length; start += 40) {
      const batch = p.changes.slice(start, start + 40);
      // Reuse the same request after a crash, even if GBrain normalized the saved Markdown.
      await this.#each(
        batch.filter((c) => c.restore),
        (c) => this.#pages.bring_back(c.slug, c.content),
      );
      const pages = batch
        .filter((c) => !c.restore)
        .map((c) => ({
          slug: c.slug,
          content: c.content,
          ...(c.revision ? { expected_revision: c.revision } : {}),
        }));
      if (!pages.length) continue;
      const request_id = p.requests![start / 40]!;
      for (let n = 0; ; n++) {
        this.#stop.signal.throwIfAborted();
        const answer = await this.#o.memory.use_for_learning(
          'put_pages',
          n ? { request_id } : { request_id, pages },
        );
        require_that(!answer.is_error);
        const { state } = JSON.parse(answer.text);
        if (state === 'committed') break;
        require_that(state === 'pending' && n < 180);
        await wait(1000, undefined, { signal: this.#stop.signal });
      }
    }
    await this.#each(p.talks, (t) => this.#pages.keep_original(t.note, t.source, t.data));
  }
  async #verify(p: Plan) {
    await this.#each(p.changes, async (c) => {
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
      if (c.slug.startsWith('sources/notes/')) {
        const rows = await this.#pages.originals(c.slug);
        require_that(
          p.talks
            .filter((t) => t.note === c.slug)
            .every((t) => rows.some((r) => r.source === t.source)),
        );
        c.originals = hash(JSON.stringify(rows));
      }
    });
    await this.#each([...new Set(p.links.map((l) => l.to_page))], async (target) => {
      const from = await this.#pages.backlinks(target);
      require_that(p.links.every((l) => l.to_page !== target || from.includes(l.from_page)));
    });
  }
  // Follow only the retained page's remarks. An ordinary link is no reason to keep its target.
  async #keep(plan: Plan) {
    const kept = new Set<string>();
    const notes = new Set(plan.items.map((i) => i.note));
    const retain_sources = (content: string) => {
      for (const line of [...entries(content), ...content.split('\n')]) {
        const r = read_remark(line);
        if (r && notes.has(r.note)) kept.add(r.note);
      }
    };
    for (const i of plan.items)
      if (!this.#o.database.read((sql) => unchanged(sql, i))) kept.add(i.note);
    await this.#each(plan.changes, async (c) => {
      const current = await this.#pages.current(c.slug);
      if (!current) {
        kept.add(c.slug);
        return;
      }
      c.title = page_title(current.content);
      if (
        current.revision !== c.saved ||
        (c.originals && hash(JSON.stringify(await this.#pages.originals(c.slug))) !== c.originals)
      ) {
        kept.add(c.slug);
        retain_sources(current.content);
        if (native_page(c.slug))
          for (const note of c.added ?? [])
            if (current.content.includes('[[' + note + ']]')) kept.add(note);
      }
    });
    // The weekly join can move a remark to a page outside this load.
    const loaded = new Set(plan.changes.map((c) => c.slug));
    const outside = new Set<string>();
    await this.#each([...notes], async (note) => {
      if (!kept.has(note))
        for (const from of await this.#pages.backlinks(note))
          if (!loaded.has(from)) outside.add(from);
    });
    await this.#each([...outside], async (slug) =>
      retain_sources((await this.#pages.current(slug))?.content ?? ''),
    );
    return [...kept];
  }
}

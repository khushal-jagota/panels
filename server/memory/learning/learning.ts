import { dirname } from 'node:path';
import { PlannerError } from '../../core/contracts.ts';
import type { Database, ReadSql } from '../../core/database/contracts.ts';
import { AgentAnswerRefused } from '../../drivers/core/question.ts';
import type { OwnedOneShotChildren } from '../../lifecycle/contracts.ts';
import type { StageGuidanceText } from '../../shared/workflow.ts';
import { apply } from '../../tickets/core/apply.ts';
import { clean_record } from '../secrets.ts';
import { read_worker_type_learning } from '../../worker_settings/service.ts';
import { find_definition, read_definitions } from '../../worker_types/store.ts';
import { read_stage_learning } from '../../worker_types/versions.ts';
import type { LearningView, LessonNotUsed } from '../contracts.ts';
import { day_bounds, days_after, local_time } from '../night.ts';
import { MemoryFolder } from '../folder.ts';
import type { MemoryService } from '../service.ts';
import type { Work } from './contracts.ts';
import { read_proposal_files } from './files.ts';
import { GuidanceWriter, guidance_lines } from './guidance.ts';
import {
  filing_instruction,
  FINISH,
  finished_work,
  FIRST_REMOVAL_INSTRUCTION,
  guided_stages,
  JOIN_INSTRUCTION,
  link_instruction,
  MODEL_FOLDER,
  REMOVAL_INSTRUCTION,
  stage_folder,
  type_folder,
} from './instructions.ts';
import {
  edit_page,
  note_page,
  original_parts,
  reading_questions,
  read_reading,
  text_parts,
} from './note.ts';
import { PageCheck, type AllowedChange, type CheckedWork, type RefusedPage } from './page_check.ts';
import { LearnedPages } from './pages.ts';
import { LearningQueue, type QueuedWork } from './queue.ts';
import {
  read_day_work,
  read_ticket_work,
  supervisors_of_day,
  tickets_with_later_words,
} from './records.ts';
import { who_wrote } from './who_wrote.ts';

const CHECK_SECONDS = 60;
/** The agent has no use left, or somebody must sign in. The work itself did not fail. */
const AGENT_WAIT_SECONDS = 900;
const RESTART_WAIT_SECONDS = 60;
/** A few edits that follow each other are one version, and one note. */
const EDIT_IS_OVER_SECONDS = 600;
const HOME = 'home';
const IDEAS = 'ideas';

export interface LearningOptions {
  readonly database: Database;
  readonly db_path: string;
  readonly server_url: string;
  readonly one_shot_children: OwnedOneShotChildren;
  readonly memory: MemoryService;
  now(): Date;
  announce(): void;
}
type Ready = NonNullable<MemoryService['ready']>;

/** The other pages of the filing are good and stand already. */
class PagesRefused extends Error {
  readonly pages: readonly RefusedPage[];
  constructor(pages: readonly RefusedPage[]) {
    super(`Some pages went back, because ${pages.flatMap(({ faults }) => faults).join('\n')}`);
    this.pages = pages;
  }
}
/**
 * Turns finished work into notes, pages and guidance, one piece after the other. A Ticket does not
 * know about it, so a failure here never holds a Ticket back.
 */
export class Learning {
  readonly #options: LearningOptions;
  readonly #queue: LearningQueue;
  readonly #pages: LearnedPages;
  readonly #check_of_pages: PageCheck;
  readonly #writer: GuidanceWriter;
  /** Missing links that an agent tried to repair already. */
  readonly #tried_links = new Set<string>();
  #wait_until = 0;
  #running: Promise<void> | null = null;
  #timer: ReturnType<typeof setInterval> | undefined;
  #closed = false;
  constructor(options: LearningOptions) {
    this.#options = options;
    this.#queue = new LearningQueue(options.database);
    this.#pages = new LearnedPages(options.memory);
    this.#check_of_pages = new PageCheck({
      pages: this.#pages,
      file: new MemoryFolder(options.db_path).pages_before_agent,
      own_words: (note) => this.#queue.own_words(note),
      written_after: (links) => this.#queue.written_after(links),
      ask: (text) => this.#ask('middle', text),
    });
    this.#writer = new GuidanceWriter({
      database: options.database,
      memory: options.memory,
      pages: this.#pages,
      database_parent: dirname(options.db_path),
      now: () => this.#now,
      own_words: (note) => this.#queue.own_words(note),
    });
  }
  start(): void {
    this.#timer = setInterval(() => this.#check(), CHECK_SECONDS * 1000);
    this.#timer.unref();
  }
  /** The front ends the agents, so this waits only for the last step. */
  async close(): Promise<void> {
    this.#closed = true;
    clearInterval(this.#timer);
    await this.#running;
  }
  /** The person says that the cause is gone. */
  try_again(): void {
    this.#wait_until = 0;
    this.#queue.try_again();
    this.#check();
  }
  /** The User read the list of the first removal and said yes. */
  allow_removal(): void {
    this.#queue.allow_removal(this.#now);
    this.#check();
  }
  view(): LearningView {
    return this.#queue.view(this.#now);
  }
  /** What the second reader stopped, and words that nobody could file. Only the User gets them. */
  not_used(): readonly LessonNotUsed[] {
    return this.#queue.not_used();
  }

  get #now(): number {
    return Math.floor(this.#options.now().getTime() / 1000);
  }
  #read<T>(read: (sql: ReadSql) => T): T {
    return this.#options.database.read(read);
  }
  /** One question without the tools of the memory. */
  async #ask(size: 'small' | 'middle', text: string): Promise<string> {
    return (await this.#options.memory.run_agent({ size, text, uses_memory: false })).text;
  }
  #check(): void {
    if (this.#closed || this.#running !== null || this.#now < this.#wait_until) return;
    if (this.#options.memory.ready === null) return;
    this.#running = this.#run()
      .catch((error: unknown) => {
        console.error('The learning stopped and tries again', error);
      })
      .finally(() => {
        this.#running = null;
        this.#options.announce();
      });
  }
  async #run(): Promise<void> {
    await this.#check_of_pages.put_back();
    const { went_back_to } = this.#options.memory;
    if (went_back_to !== null) {
      this.#queue.do_again(went_back_to);
      this.#options.memory.later_work_is_queued();
    }
    for (;;) {
      const { ready } = this.#options.memory;
      if (this.#closed || ready === null || this.#now < this.#wait_until) return;
      this.#find_work(ready);
      const work = this.#queue.next(this.#now);
      if (work === null) return;
      await this.#try(work, ready);
      this.#options.announce();
    }
  }
  async #try(work: QueuedWork, ready: Ready): Promise<void> {
    try {
      await this.#do(work, ready);
    } catch (error) {
      if (this.#closed || this.#options.memory.ready === null) return;
      if (error instanceof AgentAnswerRefused && error.refusal !== 'failed')
        this.#wait_until = this.#now + AGENT_WAIT_SECONDS;
      else if (error instanceof PlannerError && error.code === 'memory_not_ready')
        this.#wait_until = this.#now + RESTART_WAIT_SECONDS;
      else {
        console.error(`The memory could not learn from ${work.kind} ${work.subject_id}`, error);
        const is_over = this.#queue.failed(work, this.#now);
        if (is_over && work.state === 'file' && work.kind !== 'remove')
          this.#queue.keep_not_used(work.note!, [
            this.#not_filed(work.note!, error instanceof PagesRefused ? error.pages : []),
          ]);
      }
    }
  }

  /** Nothing that the User said gets lost without a sign. */
  #not_filed(note: string, refused: readonly RefusedPage[]): LessonNotUsed {
    const known = refused.length > 0 && refused.every(({ said }) => said.length > 0);
    const old = refused.flatMap(({ old_title }) => (old_title === null ? [] : [`“${old_title}”`]));
    const said = known
      ? refused.flatMap((page) => page.said)
      : this.#queue.own_words(note).map(({ text, answered }) => ({ words: text, answered }));
    return {
      title: 'The memory could not file this',
      text: old.length
        ? `These lessons did not change and possibly do not agree with your words: ${old.join(', ')}.`
        : 'Your words are saved, but a part of them is in no lesson.',
      said: [...new Map(said.map((one) => [one.words, one])).values()],
      why: 'not_filed',
      stopped_at: this.#now,
    };
  }
  /** The words until this moment are read. */
  #add_ticket(id: string, until: number): void {
    this.#queue.add({ kind: 'ticket', subject_id: id, moment: String(until) }, this.#now);
  }
  #find_work({ on_since, time_zone }: Ready): void {
    const now = this.#now;
    for (const { id, done_at } of this.#read((sql) =>
      sql.all<{ id: string; done_at: number }>(
        `SELECT id,done_at FROM tickets WHERE done_at>=? AND NOT EXISTS (SELECT 1 FROM learning_work
           WHERE kind='ticket' AND subject_id=tickets.id AND moment=CAST(tickets.done_at AS TEXT)) ORDER BY done_at`,
        [on_since],
      ),
    ))
      this.#add_ticket(id, done_at);
    for (const { worker_type, stage_id, version } of this.#read((sql) =>
      sql.all<{ worker_type: string; stage_id: string; version: number }>(
        `SELECT worker_type,stage_id,version FROM stage_versions
         WHERE saved_by_kind IS NOT NULL AND saved_at>=? AND saved_at<? ORDER BY saved_at`,
        [on_since, now - EDIT_IS_OVER_SECONDS],
      ),
    ))
      this.#queue.add(
        { kind: 'version', subject_id: `${worker_type}/${stage_id}`, moment: String(version) },
        now,
      );
    const today = local_time(this.#options.now(), time_zone).date;
    const first = local_time(new Date(on_since * 1000), time_zone).date;
    const last = this.#queue.last_day_end(HOME);
    for (let day = last && last >= first ? days_after(last, 1) : first; day < today;) {
      this.#queue.add({ kind: 'day_end', subject_id: HOME, moment: day }, now);
      day = days_after(day, 1);
    }
  }

  async #do(work: QueuedWork, ready: Ready): Promise<void> {
    const { subject_id, moment } = work;
    const [worker_type = '', stage_id = ''] = subject_id.split('/');
    if (work.state === 'file' && work.kind !== 'remove') return this.#file(work, ready);
    switch (work.kind) {
      case 'ticket':
      case 'day':
        return this.#take_note(work, ready);
      case 'version':
        await this.#writer.write_stage_page(worker_type, stage_id);
        this.#replace_dropped_text(worker_type, stage_id, ready);
        return this.#take_edit(work, worker_type, stage_id, ready);
      case 'guidance':
        if (!ready.only_my_taste && !(await this.#writer.rewrite_stage(worker_type, stage_id)))
          this.#plan_rewrite('guidance', subject_id, ready);
        break;
      case 'advice':
        if (!ready.only_my_taste) await this.#writer.rewrite_advice(worker_type);
        break;
      case 'join':
        await this.#work_in_pages({ kind: 'join' }, () => JOIN_INSTRUCTION);
        await this.#plan_guidance(work.updated_at, ready);
        break;
      case 'remove':
        if (work.state === 'read' && !this.#queue.removal_allowed()) {
          const { answer: list } = await this.#work_in_pages(
            { kind: 'links' },
            () => FIRST_REMOVAL_INSTRUCTION,
          );
          if (!list.endsWith('NONE')) return this.#queue.ask_first(work, list);
        } else await this.#work_in_pages({ kind: 'links' }, () => REMOVAL_INSTRUCTION);
        break;
      case 'day_end':
        this.#end_day(moment, ready);
    }
    this.#queue.done(work, this.#now);
  }
  #end_day(date: string, { time_zone }: Ready): void {
    const now = this.#now;
    for (const { id } of this.#read((sql) => supervisors_of_day(sql, date, time_zone)))
      this.#queue.add({ kind: 'day', subject_id: id, moment: date }, now);
    const { until } = day_bounds(date, time_zone);
    for (const id of this.#read((sql) => tickets_with_later_words(sql, date, time_zone)))
      this.#add_ticket(id, until - 1);
    if (new Date(`${date}T00:00:00Z`).getUTCDay() !== 0) return;
    this.#queue.add({ kind: 'join', subject_id: IDEAS, moment: date }, now);
    if (Number(date.slice(8)) <= 7)
      this.#queue.add({ kind: 'remove', subject_id: IDEAS, moment: date }, now);
  }

  /** The models read the work. Without a word of the User there is no note. */
  async #take_note(work: QueuedWork, { time_zone }: Ready): Promise<void> {
    const { kind, subject_id, moment } = work;
    const found = this.#read((sql): Work | null => {
      const table = kind === 'ticket' ? 'tickets' : 'managers';
      if (!sql.get(`SELECT 1 FROM ${table} WHERE id=?`, [subject_id])) return null;
      return kind === 'ticket'
        ? read_ticket_work(sql, subject_id, time_zone)
        : read_day_work(sql, subject_id, moment, time_zone);
    });
    if (found === null) return this.#queue.done(work, this.#now);
    // A Ticket that opened again has one note. New words of the User change it.
    const { read_until, note } =
      kind === 'ticket' ? this.#queue.ticket_before(work) : { read_until: null, note: null };
    const is_new = found.said.some(({ at }) => read_until === null || at > read_until);
    const answers: string[] = [];
    const pieces = is_new ? await who_wrote(found.said, (text) => this.#ask('middle', text)) : [];
    for (const text of reading_questions(found, pieces))
      answers.push(await this.#ask('small', text));
    const reading = read_reading(answers, pieces);
    if (kind === 'ticket')
      this.#options.database.write((tx) =>
        apply(tx, 'slowed_down_read', subject_id, { now: this.#now, list: reading.slowed }),
      );
    if (!is_new) return this.#queue.done(work, this.#now, note ?? undefined);
    const slug =
      work.note ?? note ?? `sources/notes/${found.date}-${subject_id.replaceAll('_', '-')}`;
    const { page, own_words } = note_page(found, reading, pieces, time_zone);
    await this.#pages.write(slug, page);
    await this.#keep_original(slug, found);
    this.#queue.file(work, this.#now, slug, own_words);
  }
  async #keep_original(slug: string, work: Work): Promise<void> {
    const pages = this.#pages;
    for (const [index, lines] of original_parts(work.lines).entries())
      await pages.keep_original(slug, `conversation-${index + 1}`, { lines });
    for (const proposal of work.proposals) {
      const { field, label } = proposal;
      const { texts, pictures } = await read_proposal_files(this.#options, work.id, proposal);
      for (const [index, file] of [{ path: '', text: proposal.text }, ...texts].entries())
        for (const [part, text] of text_parts(file.text).entries())
          await pages.keep_original(slug, `proposal-${field}-${index + 1}-${part + 1}`, {
            label,
            path: file.path || null,
            text,
          });
      for (const { name, bytes } of pictures)
        await this.#options.memory.keep_file(slug, name, bytes);
    }
  }
  /** Only an edit by the User makes a note. An agent's is not their taste, and going back to a version says no words. */
  async #take_edit(
    work: QueuedWork,
    worker_type: string,
    stage_id: string,
    { time_zone }: Ready,
  ): Promise<void> {
    const found = this.#read((sql) => {
      const definition = find_definition(sql, worker_type);
      const stage = definition?.stages.find(({ id }) => id === stage_id);
      if (!definition || !stage) return null;
      const { versions } = read_worker_type_learning(sql, worker_type).stages[stage_id]!;
      const after = versions.find(({ version }) => version === Number(work.moment));
      const before = versions.find(({ version }) => version === Number(work.moment) - 1);
      return before && after?.saved_by === 'owner' && after.went_back_to === undefined
        ? clean_record({ definition, stage, before, after })
        : null;
    });
    const lines = (text: StageGuidanceText) => guidance_lines(text);
    if (!found || lines(found.before).join('\n') === lines(found.after).join('\n'))
      return this.#queue.done(work, this.#now);
    const { definition, stage, before, after } = found;
    const { date } = local_time(new Date(after.saved_at * 1000), time_zone);
    const slug = `sources/notes/${date}-guidance-${type_folder(worker_type)}-${stage_folder(stage_id)}-v${after.version}`;
    const { page, own_words } = edit_page({
      date,
      at: after.saved_at,
      worker_type,
      type_label: definition.label,
      stage: {
        id: stage_id,
        label: stage.label,
        version: after.version,
        guidance: '',
        questions: [],
      },
      before: lines(before),
      after: lines(after),
    });
    await this.#pages.write(slug, page);
    this.#queue.file(work, this.#now, slug, own_words);
  }

  async #work_in_pages(
    allowed: AllowedChange,
    instruction: (pages: ReadonlyMap<string, string>) => string,
  ): Promise<CheckedWork<string>> {
    const done = await this.#check_of_pages.run(allowed, async (pages) => {
      const answer = await this.#options.memory.run_agent({
        size: 'middle',
        text: `${instruction(pages)}\n\n${FINISH}`,
        uses_memory: true,
      });
      return finished_work(answer.text);
    });
    await this.#repair_links();
    return done;
  }
  /** One try for each missing link, or one bad page asks an agent after each note. */
  async #repair_links(): Promise<void> {
    const { memory } = this.#options;
    const missing = (await memory.check_links()).filter((line) => !this.#tried_links.has(line));
    if (!missing.length) return;
    for (const line of missing) this.#tried_links.add(line);
    await this.#check_of_pages.run({ kind: 'links' }, () =>
      memory.run_agent({ size: 'middle', text: link_instruction(missing), uses_memory: true }),
    );
    await memory.check_links();
  }
  async #file(work: QueuedWork, ready: Ready): Promise<void> {
    const note = work.note!;
    const { stopped, refused } = await this.#work_in_pages({ kind: 'filing', note }, (pages) =>
      filing_instruction(note, this.#read(read_definitions), {
        only_my_taste: ready.only_my_taste,
        filed_before: [...pages.values()].some((page) => page.includes(`[[${note}]]`)),
      }),
    );
    const lessons = stopped.map(({ title, text, said, why }) => ({
      ...{ title, text, said, why, stopped_at: this.#now },
    }));
    // A stopped page gets no second try, because each try is another chance for a wrong page.
    const no_other_try = stopped.length > 0 && refused.length > 0;
    this.#queue.keep_not_used(
      note,
      no_other_try ? [...lessons, this.#not_filed(note, refused)] : lessons,
    );
    await this.#plan_guidance(work.updated_at, ready);
    if (refused.length && !no_other_try) throw new PagesRefused(refused);
    this.#queue.done(work, this.#now);
  }
  /** One rewrite when the day is over, however often this asks. */
  #plan_rewrite(kind: 'guidance' | 'advice', subject_id: string, { time_zone }: Ready): void {
    const { date } = local_time(this.#options.now(), time_zone);
    const { until } = day_bounds(date, time_zone);
    this.#queue.add({ kind, subject_id, moment: date }, this.#now, until);
  }
  /** A change by hand drops the text that waited, so the memory writes it again. */
  #replace_dropped_text(worker_type: string, stage_id: string, ready: Ready): void {
    const { stage, learning } = this.#read((sql) => ({
      stage: find_definition(sql, worker_type)?.stages.find(({ id }) => id === stage_id),
      learning: read_stage_learning(sql, worker_type, stage_id),
    }));
    if (stage && !learning.waiting && (!stage.learned || learning.guidance_locked))
      this.#plan_rewrite('guidance', `${worker_type}/${stage_id}`, ready);
  }
  /** Each stage whose lessons changed gets one rewrite. */
  async #plan_guidance(changed_after: number, ready: Ready): Promise<void> {
    const definitions = this.#read(read_definitions);
    for (const slug of await this.#pages.list('lesson', 'lessons/', changed_after - 1)) {
      const [, type, folder] = slug.split('/');
      const definition = definitions.find((one) => type_folder(one.worker_type) === type);
      if (!definition) continue;
      const { worker_type } = definition;
      const stage = guided_stages(definition).find(({ id }) => stage_folder(id) === folder);
      if (folder === MODEL_FOLDER) this.#plan_rewrite('advice', worker_type, ready);
      else if (stage) this.#plan_rewrite('guidance', `${worker_type}/${stage.id}`, ready);
    }
  }
}

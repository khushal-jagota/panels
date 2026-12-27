import { PlannerError } from '../core/contracts.ts';
import type { Database } from '../core/database/contracts.ts';
import { read_answer, type DatabaseReaders } from '../database_readers/index.ts';
import { AgentAnswerRefused } from '../drivers/core/question.ts';
import type {
  MonthFacts,
  WrappedMonth,
  WrappedPage,
  WrappedProblem,
  WrappedView,
} from './contracts.ts';
import { month_at, month_before, month_name } from './logic/months.ts';
import { first_message_at, read_page, read_types, save_page } from './pages.ts';
import { ENOUGH_FACTS, recipe } from './recipe.ts';
import type { FindWriter, Writer } from './writer.ts';
import { write_page } from './writing.ts';

/** The shelf goes back this far. */
const MONTHS_ON_SHELF = 12;
/** A page needs about a minute. An agent that hangs must not hold the card for longer. */
const LIMIT_MS = 10 * 60_000;

export interface WrappedOptions {
  readonly database: Database;
  readonly readers?: DatabaseReaders;
  readonly find_writer: FindWriter;
  now(): number;
}
type Running = { month: string; step: 'counting' | 'writing' };
type Failed = { month: string; problem: WrappedProblem; agent: string | null };

/** Your month, wrapped: which months wait, and the one that an agent writes now. */
export class WrappedMonths {
  readonly #options: WrappedOptions;
  /** The length of the question for each ended month, or null for a month with too little to tell. */
  readonly #lengths = new Map<string, Promise<number | null>>();
  readonly #stopping = new AbortController();
  #running: Running | null = null;
  #failed: Failed | null = null;
  #work: Promise<void> = Promise.resolve();
  constructor(options: WrappedOptions) {
    this.#options = options;
  }

  /** The shelf also counts the older months, so only its own page asks for it. */
  async view(zone: string, with_shelf: boolean): Promise<WrappedView> {
    const { database, now } = this.#options;
    const [first, types] = database.read((sql) => [first_message_at(sql), read_types(sql)]);
    const ended = month_before(month_at(now(), zone));
    const waiting: string[] = [];
    const since = first === null ? null : month_at(first, zone);
    for (let month = ended; since !== null && month >= since; month = month_before(month))
      if (waiting.push(month) === (with_shelf ? MONTHS_ON_SHELF : 1)) break;
    const open = waiting.filter((month) => !types.has(month));
    const writer = open.length > 0 ? await this.#options.find_writer() : null;
    const months: WrappedMonth[] = [...types].map(([month, type]) => ({
      ...{ month, name: month_name(month), type },
      tokens: null,
    }));
    for (const month of writer ? open : []) {
      const length = await this.#length(month, zone);
      if (length === null) continue;
      const tokens = writer!.tokens_for(length);
      months.push({ month, name: month_name(month), type: null, tokens });
    }
    months.sort((a, b) => (a.month < b.month ? 1 : -1));
    return {
      offer: months.find(({ month, type }) => month === ended && type === null) ?? null,
      months,
      running: this.#running && { ...this.#running, name: month_name(this.#running.month) },
      failed: this.#failed && { ...this.#failed, name: month_name(this.#failed.month) },
    };
  }

  page(month: string): WrappedPage {
    const page = this.#options.database.read((sql) => read_page(sql, month));
    if (!page) throw new PlannerError('not_found', 'Nobody made this month yet', { month });
    return page;
  }

  /** Starts the page. The person sees its steps in the view. A second press changes nothing. */
  start(month: string, zone: string): void {
    const { database, now } = this.#options;
    if (this.#stopping.signal.aborted)
      throw new PlannerError('server_stopping', 'Regular Staff is stopping');
    if (month >= month_at(now(), zone))
      throw new PlannerError('validation', 'This month did not end yet', { month });
    if (this.#running || database.read((sql) => read_page(sql, month))) return;
    this.#running = { month, step: 'counting' };
    this.#failed = null;
    this.#work = this.#make(month, zone).finally(() => {
      this.#running = null;
    });
  }
  async close(): Promise<void> {
    this.#stopping.abort();
    await this.#work;
  }

  async #facts(month: string, zone: string): Promise<MonthFacts> {
    const input = { month, zone };
    const answer = await read_answer(this.#options, 'wrapped_month', input, 'long');
    return JSON.parse(answer.toString()) as MonthFacts;
  }
  /** A month that ended changes no more, so one count is enough while the server runs. */
  #length(month: string, zone: string): Promise<number | null> {
    let length = this.#lengths.get(month);
    if (!length) {
      length = this.#facts(month, zone).then((facts) =>
        facts.facts.length < ENOUGH_FACTS ? null : recipe(facts).length,
      );
      length.catch(() => this.#lengths.delete(month));
      this.#lengths.set(month, length);
    }
    return length;
  }
  async #make(month: string, zone: string): Promise<void> {
    const { database, find_writer, now } = this.#options;
    let writer: Writer | null = null;
    const fail = (problem: WrappedProblem) => {
      this.#failed = { month, problem, agent: writer?.agent_label ?? null };
    };
    try {
      writer = await find_writer();
      if (!writer) return fail('no_agent');
      const { ask, model } = writer;
      const facts = await this.#facts(month, zone);
      if (facts.facts.length < ENOUGH_FACTS) return fail('little');
      this.#running = { month, step: 'writing' };
      const signal = AbortSignal.any([this.#stopping.signal, AbortSignal.timeout(LIMIT_MS)]);
      const written = await write_page(facts, (text) => ask(text, signal));
      if (!written) return fail('failed');
      const { page, tokens } = written;
      database.write((tx) => save_page(tx, page, { tokens, model, made_at: now() }));
    } catch (error) {
      if (this.#stopping.signal.aborted) return;
      console.error(`The page of ${month} was not made`, error);
      fail(error instanceof AgentAnswerRefused ? error.refusal : 'failed');
    }
  }
}

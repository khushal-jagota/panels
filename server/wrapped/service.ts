import { setTimeout } from 'node:timers/promises';
import { PlannerError } from '../core/contracts.ts';
import type { Database } from '../core/database/contracts.ts';
import { read_answer, type DatabaseReaders } from '../database_readers/index.ts';
import { AgentAnswerRefused } from '../drivers/core/question.ts';
import type {
  WrappedChoice,
  WrappedMonth,
  WrappedPage,
  WrappedProblem,
  WrappedView,
} from './contracts.ts';
import type { MonthCount } from './data.ts';
import { month_at, month_before, month_name } from './logic/months.ts';
import {
  drop_unfinished,
  first_message_at,
  read_page,
  read_types,
  read_unfinished,
  read_writer,
  save_writer,
  save_page,
  save_start,
} from './pages.ts';
import { ENOUGH_FACTS } from './recipe.ts';
import type { FindWriter } from './writer.ts';
import { judge, read_answers, write_page } from './writing.ts';

/** The shelf goes back this far. */
const MONTHS_ON_SHELF = 12;
/** A page needs about a minute. An agent that hangs must not hold the card for longer. */
const LIMIT_MS = 10 * 60_000;
const STOP_MS = 2_000;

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
  /** The first count of each ended month, or null for a month with too little to tell. */
  readonly #counts = new Map<string, Promise<MonthCount | null>>();
  /** The counts that ended. */
  readonly #counted = new Map<string, MonthCount | null>();
  /** The months that a view showed before their count, each with its time zone. */
  readonly #wanted = new Map<string, string>();
  #counts_wanted = false;
  /** The next view reports it, and the one after that counts again. */
  #count_error: { error: unknown } | null = null;
  /** It never changes, so it is read once. */
  #first_message: number | null = null;
  readonly #stopping = new AbortController();
  #running: Running | null = null;
  #failed: Failed | null = null;
  #work: Promise<void> = Promise.resolve();
  constructor(options: WrappedOptions) {
    this.#options = options;
  }

  /**
   * It waits for no count, because a count can take a minute. The shelf also counts the older months,
   * so only its own page asks for it.
   */
  async view(zone: string, with_shelf: boolean): Promise<WrappedView> {
    if (this.#count_error) {
      const { error } = this.#count_error;
      this.#count_error = null;
      throw error;
    }
    const { database, now } = this.#options;
    const [types, unfinished] = database.read((sql) => {
      this.#first_message ??= first_message_at(sql);
      return [read_types(sql), read_unfinished(sql)];
    });
    const first = this.#first_message;
    const ended = month_before(month_at(now(), zone));
    const waiting: string[] = [];
    const since = first === null ? null : month_at(first, zone);
    for (let month = ended; since !== null && month >= since; month = month_before(month))
      if (waiting.push(month) === (with_shelf ? MONTHS_ON_SHELF : 1)) break;
    const open = waiting.filter((month) => !types.has(month));
    const months: WrappedMonth[] = [...types].map(([month, type]) => ({
      ...{ month, name: month_name(month), type },
      ...{ tokens: null, counting: false },
    }));
    const with_enough: ({ month: string } & MonthCount)[] = [];
    for (const month of open) {
      const count = this.#counted.get(month);
      if (count) with_enough.push({ month, ...count });
      if (count !== undefined) continue;
      months.push({ month, name: month_name(month), type: null, tokens: null, counting: true });
      this.#wanted.set(month, zone);
    }
    void this.#count_wanted();
    const found = with_shelf || with_enough.length > 0 ? await this.#options.find_writer() : null;
    const writer = found?.writer ?? null;
    for (const { month, question_lengths } of with_enough) {
      const tokens = writer?.tokens_for(question_lengths) ?? null;
      months.push({ month, name: month_name(month), type: null, tokens, counting: false });
    }
    months.sort((a, b) => (a.month < b.month ? 1 : -1));
    const stopped: Failed | null =
      unfinished && !this.#running ? { month: unfinished, problem: 'stopped', agent: null } : null;
    const failed = this.#failed ?? stopped;
    return {
      ...(with_shelf &&
        found && {
          settings: {
            choice: writer?.choice ?? found.unavailable_choice ?? null,
            programs: found.able.map((item) => item.key),
          },
        }),
      agent: writer && { key: writer.key, label: writer.agent_label },
      missing:
        found && !writer
          ? {
              problem: found.problem,
              looking: found.looking,
              agents: found.able.map(({ label }) => label),
              silent: [...found.silent],
            }
          : null,
      offer:
        months.find(({ month, type, counting }) => month === ended && !type && !counting) ?? null,
      months,
      running: this.#running && { ...this.#running, name: month_name(this.#running.month) },
      failed: failed && { ...failed, name: month_name(failed.month) },
    };
  }

  async choose(choice: WrappedChoice) {
    const found = await this.#options.find_writer(choice);
    if (!found.writer)
      throw new PlannerError('validation', found.problem ?? 'The model is unavailable.');
    const checked = found.writer.choice;
    this.#options.database.write((tx) => save_writer(tx, checked));
  }

  page(month: string): WrappedPage {
    const page = this.#options.database.read((sql) => read_page(sql, month));
    if (!page) throw new PlannerError('not_found', 'Nobody made this month yet', { month });
    return page;
  }

  /**
   * Starts the page. The person sees its steps in the view. A second press changes nothing. Only the
   * agent that the card named gets the words.
   */
  start(month: string, zone: string, agent: string): void {
    const { database, now } = this.#options;
    if (this.#stopping.signal.aborted)
      throw new PlannerError('server_stopping', 'Regular Staff is stopping');
    if (month >= month_at(now(), zone))
      throw new PlannerError('validation', 'This month did not end yet', { month });
    if (this.#running || database.read((sql) => read_page(sql, month))) return;
    // A row without a page stays when the home stops, and then the card can say what happened.
    database.write((tx) => save_start(tx, month, now()));
    // After the write, because the write can fail, and then nothing runs.
    this.#running = { month, step: 'counting' };
    this.#failed = null;
    this.#work = this.#make(month, zone, agent).finally(() => {
      this.#running = null;
    });
  }
  async close(): Promise<void> {
    this.#stopping.abort();
    await this.#work;
  }

  async #read_month(
    month: string,
    zone: string,
    judged?: { harmless: string[]; held?: number[] },
  ): Promise<MonthCount> {
    const input = { month, zone, ...judged };
    const answer = await read_answer(this.#options, 'wrapped_month', input, 'month');
    return JSON.parse(answer.toString()) as MonthCount;
  }
  /** A month that ended changes no more, so one count is enough while the server runs. */
  #count(month: string, zone: string): Promise<MonthCount | null> {
    let count = this.#counts.get(month);
    if (!count) {
      count = this.#read_month(month, zone).then((read) => {
        const enough = read.facts.facts.length < ENOUGH_FACTS ? null : read;
        this.#counted.set(month, enough);
        return enough;
      });
      count.catch(() => this.#counts.delete(month));
      this.#counts.set(month, count);
    }
    return count;
  }
  /** One after the other, the newest first. So the page that an agent writes waits for one count at most. */
  async #count_wanted(): Promise<void> {
    if (this.#counts_wanted) return;
    this.#counts_wanted = true;
    try {
      while (this.#wanted.size > 0 && !this.#stopping.signal.aborted) {
        const month = [...this.#wanted.keys()].sort().at(-1)!;
        const zone = this.#wanted.get(month)!;
        this.#wanted.delete(month);
        await this.#count(month, zone);
      }
    } catch (error) {
      this.#wanted.clear();
      this.#count_error = { error };
    } finally {
      this.#counts_wanted = false;
    }
  }
  async #make(month: string, zone: string, agent: string): Promise<void> {
    const { database, find_writer } = this.#options;
    let label: string | null = null;
    const fail = (problem: WrappedProblem) => {
      this.#failed = { month, problem, agent: label };
      database.write(drop_unfinished);
    };
    try {
      const { writer, able } = await find_writer();
      label = able.find(({ key }) => key === agent)?.label ?? null;
      if (writer?.key !== agent) return fail('no_agent');
      label = writer.agent_label;
      const { choice } = writer;
      database.write((tx) => {
        const current = read_writer(tx);
        if (!current) save_writer(tx, choice);
        else if (
          current.account_id !== choice.account_id ||
          current.model_id !== choice.model_id ||
          current.backend_key !== choice.backend_key
        )
          throw new PlannerError('revision_conflict', 'The Wrapped choice changed.');
      });
      const count = await this.#count(month, zone);
      if (!count) return fail('little');
      this.#running = { month, step: 'writing' };
      const signal = AbortSignal.any([this.#stopping.signal, AbortSignal.timeout(LIMIT_MS)]);
      const ask = (text: string) => writer.ask(text, signal);
      const { harmless, tokens } = await judge(count.facts.to_judge, ask);
      const { held, tokens: for_answers } = await read_answers(count.facts.answers_to_no, ask);
      const { facts } = await this.#read_month(month, zone, { harmless, ...(held && { held }) });
      if (facts.facts.length < ENOUGH_FACTS) return fail('little');
      const written = await write_page(facts, ask);
      if (!written) return fail('failed');
      const cost = { tokens: tokens + for_answers + written.tokens, model: writer.model };
      database.write((tx) => save_page(tx, written.page, cost));
    } catch (error) {
      const problem = error instanceof AgentAnswerRefused ? error.refusal : 'failed';
      const { signal } = this.#stopping;
      // A stop of the home can end the agent some moments before the home itself hears of it.
      if (problem === 'failed') await setTimeout(STOP_MS, null, { signal }).catch(() => null);
      if (signal.aborted) return;
      console.error(`The page of ${month} was not made`, error);
      fail(problem);
    }
  }
}

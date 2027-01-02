import { hired } from './hired.ts';
import { PlannerError } from '../core/contracts.ts';
import type { Clock } from '../core/clock.ts';
import type { Database, TransactionSql } from '../core/database/contracts.ts';
import type { OwnedAreaContext } from '../core/authority/register.ts';
import type { StopOptions } from '../lifecycle/contracts.ts';
import type { SlotParticipant } from '../measure_sources/participants.ts';
import { current_conversation } from '../request_cards/origin.ts';
import { ScriptRunner } from '../script_runner/index.ts';
import { discover_ticket_model } from '../tickets/routes.ts';
import { CONCURRENT_LOOKS, POLL_MILLISECONDS } from './configuration.ts';
import type { GoodLook, Look, WatchFault, WatchTest, WatchUsage } from './contracts.ts';
import * as data from './data.ts';
import type { WatchRow } from './data.ts';
import { OUR_FAULT, sentence } from './logic/faults.ts';
import { Looks } from './look.ts';

/** Carries the result of a test out of a write that must not stay. */
class ThrownAway extends Error {
  readonly effect: ReturnType<typeof data.act_on>['effect'];
  constructor(effect: ReturnType<typeof data.act_on>['effect']) {
    super('A test keeps nothing.');
    this.effect = effect;
  }
}
/** Runs each script on its timer, and each test when an agent asks for it. */
export class WatchRunner implements SlotParticipant {
  private readonly context: OwnedAreaContext;
  private readonly looks: Looks;
  private readonly running = new Map<string, Promise<void>>();
  private timer: ReturnType<typeof setInterval> | undefined;
  private soon: ReturnType<typeof setTimeout> | undefined;
  private unsubscribe: (() => void) | undefined;
  private stopped = false;
  constructor(context: OwnedAreaContext) {
    this.context = context;
    this.looks = new Looks({
      services: context,
      runner: new ScriptRunner(context.home_address ?? Promise.resolve(null)),
      connections: context.connections,
      small_agent: context.small_agent,
      now: () => context.clock.nowUnix(),
    });
  }
  start(): void {
    this.context.database.write(data.restart_tests);
    // The tick of the other timers is too slow for a script that looks each minute.
    this.timer = setInterval(() => this.take_due(), POLL_MILLISECONDS);
    this.timer.unref();
    this.unsubscribe = this.context.changes.subscribe(() => {
      this.soon ??= setTimeout(() => {
        this.soon = undefined;
        this.take_due();
      }, 0);
    });
  }
  poll(_database: Database, _clock: Clock): void {
    this.take_due();
  }
  stop(_options: StopOptions): void {
    this.stopped = true;
    clearInterval(this.timer);
    clearTimeout(this.soon);
    this.unsubscribe?.();
    for (const id of this.running.keys()) this.looks.cancel(id);
  }
  async settled(): Promise<void> {
    while (this.running.size) await Promise.allSettled([...this.running.values()]);
  }

  private take_due(): void {
    if (this.stopped || this.running.size >= CONCURRENT_LOOKS) return;
    try {
      if (this.context.database.read(data.needs_refresh))
        this.write((tx, now) => data.refresh_hired(tx, now));
      const { tests, due } = this.context.database.read((sql) => ({
        tests: data.waiting_tests(sql),
        due: data.due_scripts(sql, this.context.clock.nowUnix()),
      }));
      for (const row of tests) this.take(row, (id) => this.test(row, id));
      for (const row of due) this.take(row, (id) => this.look_on_timer(row, id));
    } catch (error) {
      console.error('scripts could not be read', error);
    }
  }
  private take(row: WatchRow, work: (run_id: string) => Promise<void>): void {
    if (this.running.has(row.id) || this.running.size >= CONCURRENT_LOOKS || this.stopped) return;
    // An update or a move waits for the looks that run, and no new one starts before it ends.
    const lease = this.context.conversationSystem?.write_admission?.lease('write');
    if (lease && !lease.admitted) return lease.release();
    const task = Promise.resolve()
      .then(() => work(row.id))
      .catch((error: unknown) => console.error('a look was not saved', row.id, error))
      .finally(() => {
        lease?.release();
        this.running.delete(row.id);
      });
    this.running.set(row.id, task);
  }
  private write<T>(work: (tx: TransactionSql, now: number) => T): T {
    this.context.assert_database_owned();
    return this.context.database.write((tx) => work(tx, this.context.clock.nowUnix()));
  }
  private async look(
    row: WatchRow,
    run_id: string,
    how: { text: string; memory: string; with_cards: boolean },
  ): Promise<Look> {
    const refused = this.write((tx, now) => data.approval_fault(tx, row, how.text, now));
    if (refused)
      return {
        state: 'failed',
        reads: {},
        fault: refused,
        usage: { calls: 0, models: [], cost_usd: 0 },
      };
    const principal = data.owner_of(row);
    const { last, conversationId } = this.context.database.read((sql) => ({
      last: data.last_ticket(sql, row),
      conversationId: how.with_cards ? current_conversation(sql, principal) : null,
    }));
    const bindings = hired(row)?.bindings;
    const look = await this.looks.look({
      bindings,
      run_id,
      script: {
        script_id: row.id,
        legacy_account_id: how.with_cards ? row.legacy_account_id : row.tested_legacy_account_id,
        name: row.name,
        sha256: data.text_sha(how.text),
        text: how.text,
      },
      caller: { principal, conversationId },
      context: {
        ...(bindings && {
          services: Object.fromEntries(
            Object.entries(bindings).map(([name, value]) => [name, value.service]),
          ),
        }),
        memory: how.memory,
        last_ticket: last,
        can_start_tickets: principal.kind !== 'ticket',
      },
    });
    if (look.state !== 'good' || !look.good.ticket) return look;
    // The search for the model can ask a machine, so it comes before the write.
    try {
      const ticket = await discover_ticket_model(this.context.database, look.good.ticket);
      return { ...look, good: { ...look.good, ticket } };
    } catch (error) {
      return {
        state: 'failed',
        reads: look.reads,
        usage: look.usage,
        fault: this.not_saved(row, error),
      };
    }
  }
  private not_saved(row: WatchRow, error: unknown): WatchFault {
    if (!(error instanceof PlannerError)) {
      console.error('a look was not saved', row.id, error);
      return { code: 'not_saved', message: OUR_FAULT };
    }
    return { code: 'not_saved', message: 'The Ticket was refused. ' + sentence(error.message) };
  }
  /** Each end of a look moves its next time, or the script would read the service again at once. */
  private async look_on_timer(row: WatchRow, run_id: string): Promise<void> {
    let usage: WatchUsage | undefined;
    try {
      const accounts = Object.keys(JSON.parse(row.reads) as object);
      const paused = this.looks.paused_until(accounts);
      if (paused !== null) return this.write((tx) => data.wait_for_service(tx, row, paused));
      const look = await this.look(row, run_id, {
        text: row.tested_text!,
        memory: row.memory,
        with_cards: false,
      });
      usage = look.usage;
      if (look.state === 'interrupted') return;
      if (look.state === 'paused')
        return this.write((tx) => data.wait_for_service(tx, row, look.until, look.usage));
      if (look.state === 'failed')
        return this.write((tx, now) =>
          data.finish_failed_look(tx, row, look.fault, now, look.usage),
        );
      this.write((tx, now) => data.finish_good_look(tx, row, look, now));
    } catch (error) {
      const fault = this.not_saved(row, error);
      try {
        this.write((tx, now) => data.finish_failed_look(tx, row, fault, now, usage));
      } catch (again) {
        this.write((tx, now) => data.skip_look(tx, row, now));
        throw again;
      }
    }
  }
  private async test(asked: WatchRow, run_id: string): Promise<void> {
    const { id, memory } = JSON.parse(asked.test!) as Extract<WatchTest, { state: 'waiting' }>;
    const row = this.write((tx) => data.start_test(tx, asked.id, id));
    if (!row) return;
    const look = await this.look(row, run_id, {
      text: row.text,
      memory: memory ?? row.memory,
      with_cards: true,
    }).catch((error: unknown): Look => ({
      state: 'failed',
      reads: {},
      fault: this.not_saved(row, error),
    }));
    if (look.state === 'interrupted') {
      if (!this.stopped) this.write(data.restart_tests);
      return;
    }
    const { reads, usage } = look;
    const failed = (fault: WatchFault): WatchTest => ({
      state: 'failed',
      id,
      at: this.context.clock.nowUnix(),
      fault,
      reads,
      usage,
    });
    let test: WatchTest;
    if (look.state === 'paused')
      test = failed({ code: 'slow_down', message: `${look.reason} Test again later.` });
    else if (look.state === 'failed') test = failed(look.fault);
    else
      try {
        test = {
          state: 'passed',
          id,
          at: this.context.clock.nowUnix(),
          would: {
            ...this.rehearse(row, look.good),
            finished: look.good.finished,
            memory: look.good.memory ?? memory ?? row.memory,
          },
          reads,
          usage,
        };
      } catch (error) {
        test = failed(this.not_saved(row, error));
      }
    this.write((tx, now) => data.finish_test(tx, row.id, test, row.text, now));
  }
  /** Does the real write and throws it away, so a test finds each refusal that the timer would. */
  private rehearse(row: WatchRow, good: GoodLook): ThrownAway['effect'] {
    try {
      this.write((tx, now) => {
        throw new ThrownAway(data.act_on(tx, row, good, now).effect);
      });
    } catch (error) {
      if (error instanceof ThrownAway) return error.effect;
      throw error;
    }
    throw new Error('A test kept its write.');
  }
}

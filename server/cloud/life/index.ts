/** Decides and does the next step of each cloud computer, one step at a time for each. */
import { setTimeout as delay } from 'node:timers/promises';
import { isDeepStrictEqual } from 'node:util';
import type { ReadSql } from '../../core/database/contracts.ts';
import { PlannerError } from '../../core/contracts.ts';
import { sign_in_failure } from '../../conversation/record/data/sign_in_failure.ts';
import { now_ms } from '../../executor/clock.ts';
import { read_presence } from '../../executor/home_presence_store.ts';
import { judge_presence } from '../../executor/logic/presence.ts';
import { timer_can_fire, waiting_work } from '../../executor/waiting_work.ts';
import { machine_is_removed } from '../../machines/data.ts';
import { machine_joined } from '../../machines/removal.ts';
import { supervisor_id, supervisor_with_id } from '../../managers/supervisors.ts';
import { recipient_keeps_notices } from '../../message_delivery/data/lifecycles.ts';
import {
  conversation_has_open_messages,
  message_has_outcome,
} from '../../message_delivery/data/messages.ts';
import { read_server_location } from '../../server_link/data.ts';
import type { CloudProblem } from '../../shared/cloud.ts';
import type { TrackedWaitHandle } from '../../stalls/contracts.ts';
import { WAITS } from '../../stalls/registry.ts';
import { may_start_turn } from '../../tickets/data/index.ts';
import type { WorkMoveOwner } from '../../work_moves/contracts.ts';
import { move_account, read_work } from '../../work_moves/data.ts';
import { read_active_operations } from '../../work_moves/operations.ts';
import { work_on_machine, work_on_machines } from '../../work_moves/removed_machine.ts';
import type { CloudParts, HomeLink } from '../contracts.ts';
import {
  account_exists,
  accounts_connected,
  CLOUD_ACCOUNT,
  connected_account,
  end_cloud_computer,
  list_cloud_computers,
  read_cloud_computer,
  tickets_without_their_computer,
  write_account,
  write_failed_tries,
  write_problem,
  write_waking,
} from '../data.ts';
import type { CloudComputer, StoredProblem } from '../data.ts';
import { BoxRefusal } from '../host/contracts.ts';
import type { BoxSeller } from '../host/contracts.ts';
import { cloud_is_on } from '../switch.ts';
import { next_step } from './step.ts';
import type { CloudFacts, CloudStep } from './step.ts';

const START_TRIES = 3;
const SILENT_MS = 5 * 60_000;
/** The home refuses old machine code, which then updates itself over the link. */
const UPDATE_MS = 15 * 60_000;
/** After this time, a person must hear why the setup does not start. */
const BUSY_MS = 60 * 60_000;
const LOOK_MS = 5_000;
/** A burst of saves asks once. */
const QUIET_MS = 200;
const FIRST_RETRY_MS = 5_000;
const LONGEST_RETRY_MS = 10 * 60_000;
/** The caller of `awake` has this long to send its request. */
const HELD_AWAKE_MS = 60_000;
const RESERVED_MS = 60_000;
const CONTINUE_AGAIN_MS = 60_000;
/** The lease must be newer than the end of the last command, or it can miss the turn that it began. */
const LEASE_MARGIN_MS = 2_000;

interface OpenLink {
  readonly link: HomeLink;
  readonly opened_at_ms: number;
  readonly renew_at_ms: number;
}
export function box_name(sql: ReadSql, machine_id: string): string {
  return `rs-${read_server_location(sql)!.server_id.slice(0, 8)}-${machine_id}`;
}
export class CloudLife {
  private readonly parts: CloudParts;
  /** The newest link is the last one. An older one ends by itself, after its last request. */
  private readonly links = new Map<string, OpenLink[]>();
  private readonly steps = new Map<string, Promise<void>>();
  private readonly retries = new Map<
    string,
    { at_ms: number; wait_ms: number; busy_since_ms: number | null }
  >();
  private readonly held_awake = new Map<string, number>();
  private readonly reserved = new Map<string, number>();
  private readonly replacing = new Set<string>();
  private readonly continued = new Map<string, number>();
  private readonly failing = new Map<string, TrackedWaitHandle>();
  private readonly stopping = new AbortController();
  private interval: ReturnType<typeof setInterval> | undefined;
  private soon: ReturnType<typeof setTimeout> | undefined;
  private unsubscribe: (() => void) | undefined;
  constructor(parts: CloudParts) {
    this.parts = parts;
  }
  start(): void {
    if (this.stopping.signal.aborted) return;
    this.unsubscribe = this.parts.changes.subscribe(() => this.look_soon());
    this.interval = setInterval(() => this.look(), LOOK_MS);
    this.look();
  }
  /** The boxes go on with their work. */
  stop(): void {
    this.unsubscribe?.();
    clearInterval(this.interval);
    clearTimeout(this.soon);
    this.stopping.abort(new Error('The home stops.'));
    for (const machine_id of [...this.failing.keys()]) this.no_alarm(machine_id);
    for (const links of this.links.values()) for (const { link } of links) link.close();
  }
  async settled(): Promise<void> {
    await Promise.all(this.steps.values());
  }
  /** A message can name its new computer some seconds before it waits there. */
  reserved_now(machine_id: string): void {
    this.reserved.set(machine_id, now_ms() + RESERVED_MS);
  }
  /**
   * Ends when the machine answers. It stays awake long enough for the caller's request.
   * While the switch is off, only a deletion can wake a computer.
   */
  async awake(machine_id: string, for_deletion = false): Promise<void> {
    for (;;) {
      const allowed = for_deletion || this.parts.database.read(cloud_is_on);
      const answer = this.parts.database.read((sql) => {
        const computer = read_cloud_computer(sql, machine_id);
        if (
          computer === null ||
          machine_is_removed(sql, machine_id) ||
          this.is_present(sql, machine_id)
        )
          return 'ready';
        if (stops_the_computer(computer.problem) || !allowed) return 'stopped';
        return computer.account_id === null && !accounts_connected(sql) ? 'stopped' : 'waits';
      });
      if (allowed) this.held_awake.set(machine_id, now_ms() + HELD_AWAKE_MS);
      if (answer === 'ready') return;
      if (answer === 'stopped')
        throw new PlannerError(
          'validation',
          'The cloud computer cannot start now. Its Ticket or Manager says why.',
          { machine_id },
        );
      this.look();
      await delay(QUIET_MS, undefined, { signal: this.stopping.signal });
    }
  }
  /** A person asked, so earlier failures do not count. */
  try_again(machine_id: string): void {
    this.retries.delete(machine_id);
    this.parts.database.write((tx) => {
      write_problem(tx, machine_id, null, now_ms());
      write_failed_tries(tx, machine_id, 0);
    });
    this.look();
  }
  private look_soon(): void {
    this.soon ??= setTimeout(() => {
      this.soon = undefined;
      this.look();
    }, QUIET_MS);
  }
  private look(): void {
    if (this.stopping.signal.aborted || !this.parts.writes_open()) return;
    const { database } = this.parts;
    const on = database.read(cloud_is_on);
    if (on)
      for (const ticket_id of database.read(tickets_without_their_computer))
        this.replace(ticket_id);
    const { computers, work } = database.read((sql) => {
      const computers = list_cloud_computers(sql);
      return {
        computers,
        work: work_on_machines(
          sql,
          computers.map(({ machine_id }) => machine_id),
        ),
      };
    });
    for (const computer of computers) {
      const { machine_id } = computer;
      const owner = work.get(machine_id)![0];
      if (this.steps.has(machine_id)) continue;
      if ((this.retries.get(machine_id)?.at_ms ?? 0) > now_ms()) continue;
      try {
        if (this.lost_its_account(computer)) continue;
        if (on) {
          this.check_sign_in(computer, owner);
          this.continue_after_sign_in(machine_id, owner);
        }
        const facts = database.read((sql) => this.facts(sql, computer, on, owner));
        if (!on && facts.has_owner && !facts.waits) {
          // A box without a link ends its turn, keeps the result and sleeps.
          void this.close_links(machine_id);
          this.no_alarm(machine_id);
          continue;
        }
        if (facts.present && computer.failed_tries > 0)
          database.write((tx) => write_failed_tries(tx, machine_id, 0));
        const step = next_step(facts);
        if (step !== null) this.begin(computer, step);
      } catch (error) {
        // One bad record must not stop the other computers.
        console.error(`Cannot read the state of cloud computer ${machine_id}`, error);
      }
    }
  }
  /** A Ticket that opens again after Done, when its computer is gone. */
  private replace(ticket_id: string): void {
    if (this.replacing.has(ticket_id)) return;
    this.replacing.add(ticket_id);
    void this.parts
      .replace(ticket_id)
      .catch((error: unknown) => {
        if (!this.stopping.signal.aborted)
          console.error(`Ticket ${ticket_id} did not get a new cloud computer`, error);
      })
      .finally(() => this.replacing.delete(ticket_id));
  }
  /** Nobody can reach a box after its account is gone. */
  private lost_its_account({ machine_id, account_id, problem }: CloudComputer): boolean {
    const { database } = this.parts;
    if (account_id === null || problem?.kind === 'lost') return false;
    if (database.read((sql) => account_exists(sql, account_id))) return false;
    void this.close_links(machine_id);
    database.write((tx) => {
      if (machine_joined(tx, machine_id) && !machine_is_removed(tx, machine_id))
        write_problem(tx, machine_id, { kind: 'lost' }, now_ms());
      else end_cloud_computer(tx, machine_id, false);
    });
    return true;
  }
  /** The seller has no part in this problem, so the computer goes on with its other steps. */
  private check_sign_in({ machine_id, problem }: CloudComputer, owner?: WorkMoveOwner): void {
    const missing = this.parts.database.read((sql) => this.missing_sign_in(sql, machine_id, owner));
    const shown =
      problem?.kind === 'first_sign_in' ||
      (problem?.kind === 'sign_in' && problem.account !== CLOUD_ACCOUNT);
    if ((problem !== null && !shown) || isDeepStrictEqual(missing, problem)) return;
    this.parts.database.write((tx) => write_problem(tx, machine_id, missing, now_ms()));
  }
  private missing_sign_in(
    sql: ReadSql,
    machine_id: string,
    owner: WorkMoveOwner | undefined,
  ): StoredProblem | null {
    if (owner === undefined || !accounts_connected(sql)) return null;
    const failed = this.failed_without_sign_in(sql, owner);
    if (failed === null && !waiting_work(sql, machine_id)) return null;
    const backend = move_account(read_work(sql, owner));
    const state = this.parts.sign_ins.state(sql, backend);
    if (state === 'signed_in' && (failed === null || failed.has_new_sign_in)) return null;
    return state === 'none' ? { kind: 'first_sign_in' } : { kind: 'sign_in', account: backend };
  }
  /** Null after each later message, and while the agent must not work. */
  private failed_without_sign_in(sql: ReadSql, owner: WorkMoveOwner) {
    const work = read_work(sql, owner);
    const { conversation_id } = work;
    const backend = move_account(work);
    if (conversation_id === null) return null;
    const failure = sign_in_failure(sql, conversation_id);
    if (
      failure === null ||
      conversation_has_open_messages(sql, conversation_id) ||
      may_start_turn(sql, conversation_id, null, 'message') !== null ||
      (owner.kind !== 'ticket' &&
        !recipient_keeps_notices(sql, supervisor_with_id(supervisor_id(owner))))
    )
      return null;
    const { sign_ins } = this.parts;
    return {
      conversation_id,
      message_id: `sign_in:${conversation_id}:${failure.sequence}`,
      has_new_sign_in:
        sign_ins.state(sql, backend) === 'signed_in' &&
        sign_ins.signed_in_at_ms(sql, backend) > failure.failed_at * 1000,
    };
  }
  private continue_after_sign_in(machine_id: string, owner?: WorkMoveOwner): void {
    const { database } = this.parts;
    const next = database.read((sql) => {
      const failed = owner && this.failed_without_sign_in(sql, owner);
      return owner &&
        failed?.has_new_sign_in &&
        !message_has_outcome(sql, failed.conversation_id, failed.message_id)
        ? { owner, ...failed }
        : null;
    });
    if (next === null || (this.continued.get(next.message_id) ?? 0) > now_ms()) return;
    this.continued.set(next.message_id, now_ms() + CONTINUE_AGAIN_MS);
    void this.parts
      .continue_work(next.owner, next.conversation_id, next.message_id)
      .catch((error: unknown) => {
        if (!this.stopping.signal.aborted)
          console.error(`The agent on cloud computer ${machine_id} did not go on`, error);
      });
  }
  private is_present(sql: ReadSql, machine_id: string): boolean {
    return judge_presence(read_presence(sql, machine_id), now_ms()).presence === 'present';
  }
  private facts(
    sql: ReadSql,
    computer: CloudComputer,
    on: boolean,
    owner: WorkMoveOwner | undefined,
  ): CloudFacts {
    const { machine_id, problem, problem_since_ms } = computer;
    const now = now_ms();
    const presence = read_presence(sql, machine_id);
    const last_command =
      sql.get<{ at: number | null }>(
        'SELECT MAX(finished_at_ms) AS at FROM executor_commands WHERE machine_id=?',
        [machine_id],
      )?.at ?? 0;
    const link = this.links.get(machine_id)?.at(-1);
    const joined = machine_joined(sql, machine_id);
    const held = (this.held_awake.get(machine_id) ?? 0) > now;
    const moving = move_uses(sql, machine_id);
    const owned = owner !== undefined;
    // Its agent worked after the last check, so it can have pushed what was missing.
    const check_again = problem?.kind === 'work_not_pushed' && last_command > problem_since_ms!;
    if (owned) this.reserved.delete(machine_id);
    return {
      removed: machine_is_removed(sql, machine_id),
      has_owner: moving || owned || (this.reserved.get(machine_id) ?? 0) > now,
      joined,
      ready: accounts_connected(sql) && this.missing_sign_in(sql, machine_id, owner) === null,
      // While the switch is off, only a deletion holds a computer awake, and nothing makes one.
      waits: on
        ? held ||
          moving ||
          waiting_work(sql, machine_id) ||
          (owned && timer_can_fire(sql, machine_id))
        : held && joined,
      problem: check_again ? null : (problem?.kind ?? null),
      link: link === undefined ? 'closed' : link.renew_at_ms <= now ? 'ends_soon' : 'open',
      present: judge_presence(presence, now).presence === 'present',
      silent:
        link !== undefined &&
        // Refused machine code also makes contact, but nothing can work with it.
        Math.max(link.opened_at_ms, presence?.last_lease_at_ms ?? 0) +
          (presence?.refusal == null ? SILENT_MS : UPDATE_MS) <
          now,
      asleep: presence?.asleep_since_ms != null,
      can_sleep:
        presence?.lease?.can_sleep === true &&
        presence.last_lease_at_ms! > last_command + LEASE_MARGIN_MS,
    };
  }
  private begin(computer: CloudComputer, step: CloudStep): void {
    const { machine_id } = computer;
    const work = this.do(computer, step)
      .then(() => {
        this.retries.delete(machine_id);
        this.no_alarm(machine_id);
      })
      .catch((error: unknown) => {
        if (this.stopping.signal.aborted) return;
        try {
          this.failed(machine_id, step, error);
        } catch (failure) {
          console.error(`Cannot save the failure of cloud computer ${machine_id}`, failure);
        }
      })
      .finally(() => {
        this.steps.delete(machine_id);
        if (!this.stopping.signal.aborted) this.look_soon();
      });
    this.steps.set(machine_id, work);
  }
  private do(computer: CloudComputer, step: CloudStep): Promise<void> {
    switch (step) {
      case 'delete_box':
        return this.delete_box(computer);
      case 'forget_lost':
        return this.parts.removals.gone(computer.machine_id, null).then(() => {});
      case 'remove':
        return this.remove(computer.machine_id);
      case 'set_up':
        return this.set_up(computer);
      case 'open_link':
        return this.open_link(computer.machine_id, computer.account_id!);
      case 'end_silent_link':
        return this.end_silent_link(computer.machine_id);
      case 'let_sleep':
        return this.let_sleep(computer.machine_id);
    }
  }
  /** Ends at once when the home stops. What the seller still answers then has no effect. */
  private async within_life<T>(work: Promise<T>): Promise<T> {
    const { signal } = this.stopping;
    signal.throwIfAborted();
    const stopped = Promise.withResolvers<never>();
    const abort = () => stopped.reject(signal.reason);
    signal.addEventListener('abort', abort, { once: true });
    try {
      return await Promise.race([work, stopped.promise]);
    } finally {
      signal.removeEventListener('abort', abort);
    }
  }
  private name(machine_id: string): string {
    return this.parts.database.read((sql) => box_name(sql, machine_id));
  }
  private async delete_box({ machine_id, account_id }: CloudComputer): Promise<void> {
    this.close_links(machine_id);
    const { database } = this.parts;
    const reachable =
      account_id !== null && database.read((sql) => account_exists(sql, account_id));
    if (reachable)
      await this.within_life(this.parts.seller(account_id).remove(this.name(machine_id)));
    database.write((tx) => end_cloud_computer(tx, machine_id, reachable));
    this.held_awake.delete(machine_id);
    this.reserved.delete(machine_id);
  }
  private async remove(machine_id: string): Promise<void> {
    const { removals, database } = this.parts;
    // The question about its work is also a command, but it names no conversation.
    const newest_command = (sql: ReadSql) =>
      sql.get<{ row: number | null }>(
        'SELECT MAX(rowid) AS row FROM executor_commands WHERE machine_id=? AND conversation_id IS NOT NULL',
        [machine_id],
      )!.row;
    const before = database.read(newest_command);
    // A message can come while the machine looks for its work, and its turn can even be over.
    const still_free = (sql: ReadSql) => {
      const computer = read_cloud_computer(sql, machine_id);
      if (computer === null) return true;
      const { has_owner, waits } = this.facts(
        sql,
        computer,
        cloud_is_on(sql),
        work_on_machine(sql, machine_id)[0],
      );
      return !has_owner && !waits && newest_command(sql) === before;
    };
    await this.within_life(
      removals.remove(machine_id, still_free).then(({ finished }) => finished),
    );
    const check = removals.view(machine_id)?.check;
    if (check?.state === 'kept')
      database.write((tx) =>
        write_problem(
          tx,
          machine_id,
          { kind: 'work_not_pushed', kept: check.kept, count: check.count },
          now_ms(),
        ),
      );
    if (check?.state === 'stopped') throw new Error(check.error);
  }
  private async set_up(computer: CloudComputer): Promise<void> {
    const { database } = this.parts;
    const { machine_id } = computer;
    const account_id = database.write((tx) => {
      const account = connected_account(tx)!;
      write_account(tx, machine_id, account);
      return account;
    });
    const seller = this.parts.seller(account_id);
    const name = this.name(machine_id);
    this.close_links(machine_id);
    const set_up = await this.within_life(this.parts.prepare_set_up(this.stopping.signal));
    // An earlier try can still run in its box, and only an empty one has a known state.
    await this.within_life(this.empty_box(seller, name));
    try {
      await this.within_life(
        set_up({
          seller,
          name,
          machine_id,
          open_link: () => this.open_link(machine_id, account_id),
          signal: this.stopping.signal,
        }),
      );
    } catch (error) {
      this.close_links(machine_id);
      throw error;
    }
    database.write((tx) => {
      write_failed_tries(tx, machine_id, 0);
      write_problem(tx, machine_id, null, now_ms());
    });
  }
  private async empty_box(seller: BoxSeller, name: string): Promise<void> {
    await seller.remove(name);
    await seller.make(name);
  }
  private async open_link(machine_id: string, account_id: string): Promise<void> {
    const { database, seller, accept_link } = this.parts;
    const now = now_ms();
    if (!this.links.has(machine_id) && database.read((sql) => machine_joined(sql, machine_id)))
      database.write((tx) => write_waking(tx, machine_id, now));
    const opening = seller(account_id).connect(this.name(machine_id));
    // A link that opens after the stop would stay open.
    void opening.then(
      ({ stream }) => this.stopping.signal.aborted && stream.destroy(),
      () => {},
    );
    const { stream, ends_at } = await this.within_life(opening);
    const link = accept_link(stream, machine_id);
    const open: OpenLink = {
      link,
      opened_at_ms: now,
      renew_at_ms: now + (ends_at * 1000 - now) * 0.8,
    };
    this.links.set(machine_id, [...(this.links.get(machine_id) ?? []), open]);
    void link.closed.then(() => {
      const left = (this.links.get(machine_id) ?? []).filter((other) => other !== open);
      if (left.length) this.links.set(machine_id, left);
      else this.links.delete(machine_id);
      if (!this.stopping.signal.aborted) this.look_soon();
    });
    if (database.read((sql) => read_cloud_computer(sql, machine_id))?.problem != null)
      database.write((tx) => this.reached(tx, machine_id));
  }
  /** The seller answered, so its refusal is over. Work that only this box has is still there. */
  private reached(tx: Parameters<typeof write_problem>[0], machine_id: string): void {
    const problem = read_cloud_computer(tx, machine_id)?.problem ?? null;
    if (stops_the_computer(problem)) write_problem(tx, machine_id, null, now_ms());
  }
  private close_links(machine_id: string): Promise<unknown> {
    const links = this.links.get(machine_id) ?? [];
    this.links.delete(machine_id);
    for (const { link } of links) link.close();
    return Promise.all(links.map(({ link }) => link.closed));
  }
  private async end_silent_link(machine_id: string): Promise<void> {
    await this.close_links(machine_id);
    const presence = this.parts.database.read((sql) => read_presence(sql, machine_id));
    throw new Error(
      presence?.refusal == null
        ? 'The cloud computer started, but it did not answer.'
        : 'The cloud computer has an old version of Regular Staff, and its update did not work.',
    );
  }
  private async let_sleep(machine_id: string): Promise<void> {
    await this.close_links(machine_id);
    (await this.parts.presence(machine_id)).fell_asleep();
    this.parts.database.write((tx) => write_waking(tx, machine_id, null));
  }
  private failed(machine_id: string, step: CloudStep, error: unknown): void {
    const refusal = error instanceof BoxRefusal ? error : null;
    const reason = error instanceof Error ? error.message : String(error);
    console.warn(`Cloud computer ${machine_id}: ${step} failed: ${with_causes(error)}`);
    const retry = this.retries.get(machine_id);
    const busy_since_ms =
      step === 'set_up' && refusal?.kind === 'busy' ? (retry?.busy_since_ms ?? now_ms()) : null;
    const problem = this.parts.database.write((tx) => {
      const computer = read_cloud_computer(tx, machine_id);
      if (computer === null) return null;
      // A box that joined is complete, also when its last command then lost its connection.
      const complete = step === 'set_up' && machine_joined(tx, machine_id);
      const counts = is_failed_try(step, refusal) && !complete;
      const stops =
        (counts && computer.failed_tries + 1 >= START_TRIES) ||
        (!complete && busy_since_ms !== null && busy_since_ms + BUSY_MS <= now_ms());
      const problem = problem_after(step, refusal, stops ? reason : null);
      if (counts) write_failed_tries(tx, machine_id, computer.failed_tries + 1);
      if (problem !== null) write_problem(tx, machine_id, problem, now_ms());
      return problem;
    });
    const wait_ms = Math.min(LONGEST_RETRY_MS, (retry?.wait_ms ?? FIRST_RETRY_MS / 2) * 2);
    const asked = refusal?.retry_after_seconds;
    this.retries.set(machine_id, {
      wait_ms,
      busy_since_ms,
      at_ms: now_ms() + (asked == null ? wait_ms : asked * 1000),
    });
    if (problem?.kind === 'setup_failed' && step === 'set_up') this.drop_failed_box(machine_id);
    // A person sees a problem at the Ticket. Nobody sees tries that fail again and again.
    if (problem !== null) this.no_alarm(machine_id);
    else if (this.failing.has(machine_id)) this.failing.get(machine_id)!.set_detail(reason);
    else
      this.failing.set(
        machine_id,
        WAITS.track('cloud_computer_failing', machine_id, { detail: reason }),
      );
  }
  private no_alarm(machine_id: string): void {
    this.failing.get(machine_id)?.close();
    this.failing.delete(machine_id);
  }
  private drop_failed_box(machine_id: string): void {
    const account_id = this.parts.database.read((sql) =>
      read_cloud_computer(sql, machine_id),
    )?.account_id;
    if (account_id == null) return;
    void this.parts
      .seller(account_id)
      .remove(this.name(machine_id))
      .catch((error: unknown) => console.warn('Cannot delete the box of a failed setup', error));
  }
}
/** `stop_reason` is null while the home tries again by itself. */
function problem_after(
  step: CloudStep,
  refusal: BoxRefusal | null,
  stop_reason: string | null,
): CloudProblem | null {
  switch (refusal?.kind) {
    case 'payment':
    case 'plan_full':
      return { kind: refusal.kind };
    case 'login_ended':
      return { kind: 'sign_in', account: CLOUD_ACCOUNT };
    case 'gone':
      // The seller also says so for a moment after we removed a box ourselves.
      if (step === 'open_link') return { kind: 'lost' };
  }
  return stop_reason === null ? null : { kind: 'setup_failed', reason: stop_reason };
}
/** The words for a person hide what the seller or the network said. */
function with_causes(error: unknown): string {
  if (!(error instanceof Error)) return String(error);
  return error.cause === undefined
    ? error.message
    : `${error.message} Cause: ${with_causes(error.cause)}`;
}
/** Work that moves here names this machine only at the end, and work that leaves needs both machines. */
function move_uses(sql: ReadSql, machine_id: string): boolean {
  return read_active_operations(sql).some(
    (move) =>
      move.machine_id === machine_id ||
      move.items.some((item) => {
        if (item.result !== null) return false;
        try {
          return read_work(sql, item.owner).machine_id === machine_id;
        } catch (error) {
          if (error instanceof PlannerError) return false;
          throw error;
        }
      }),
  );
}
/** The computer still runs when an agent has no sign-in, or when only it has some work. */
function stops_the_computer(problem: StoredProblem | null): boolean {
  if (problem === null || problem.kind === 'work_not_pushed' || problem.kind === 'first_sign_in')
    return false;
  return problem.kind !== 'sign_in' || problem.account === CLOUD_ACCOUNT;
}
/** The other refusals end by themselves or after an act of the person, so they are no failed try. */
function is_failed_try(step: CloudStep, refusal: BoxRefusal | null): boolean {
  if (step === 'end_silent_link') return true;
  return (
    step === 'set_up' && (refusal === null || refusal.kind === 'other' || refusal.kind === 'gone')
  );
}

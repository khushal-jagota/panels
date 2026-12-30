/** FIFO process ownership. No lock survives a provider call unless the rule requires it. */
import type {
  BackendChild,
  BackendEventSink,
  TurnToken,
  ChildReference,
} from '../backends/contracts.ts';
import type { BackendSelection } from '../../drivers/core/selection.ts';
import { wait_for_item } from '../../executor/item_budget.ts';
import type { ConversationRecord, RunningTurn } from '../record/contracts.ts';
import type { ConversationPhase, Message, ReservedTurn } from './contracts.ts';
import { Deferred } from '../../core/deferred.ts';
import type { AnswerFate } from '../contracts.ts';

/** A message to this conversation goes to a program that is already there. */
export function has_agent_program(state: ConversationState): boolean {
  return state.child !== null && !state.child_is_quarantined;
}

export class FifoLock {
  #locked = false;
  readonly #waiters: (() => void)[] = [];
  get locked(): boolean {
    return this.#locked;
  }
  async acquire(deadline?: number): Promise<() => void> {
    if (this.#locked) {
      let resumed = false;
      let resume!: () => void;
      const waiting = new Promise<void>((resolve) => {
        resume = () => {
          resumed = true;
          resolve();
        };
        this.#waiters.push(resume);
      });
      try {
        await wait_for_item(waiting, deadline);
      } catch (error) {
        const position = this.#waiters.indexOf(resume);
        if (position >= 0) this.#waiters.splice(position, 1);
        else if (resumed) this.release_next();
        throw error;
      }
    } else {
      this.#locked = true;
    }
    let released = false;
    return () => {
      if (released) throw new Error('conversation lock released twice');
      released = true;
      this.release_next();
    };
  }
  private release_next(): void {
    const next = this.#waiters.shift();
    if (next) next();
    else this.#locked = false;
  }
  async run<T>(work: () => T | Promise<T>): Promise<T> {
    const release = await this.acquire();
    try {
      return await work();
    } finally {
      release();
    }
  }
}
/** One lock for each name, for as long as someone uses it. */
export class NamedFifoLocks {
  readonly #locks = new Map<string, FifoLock>();
  async run<T>(name: string, work: () => T | Promise<T>): Promise<T> {
    const lock = this.#locks.get(name) ?? new FifoLock();
    this.#locks.set(name, lock);
    try {
      return await lock.run(work);
    } finally {
      if (!lock.locked) this.#locks.delete(name);
    }
  }
}
export interface SavedMessages {
  queue(): readonly Message[];
  /** Also the messages of an archived agent. */
  whole_queue(): readonly Message[];
  awaits_steer_answer(): boolean;
}
export class ConversationState {
  record: ConversationRecord;
  readonly lock = new FifoLock();
  closing = false;
  preparing_child: BackendChild | null = null;
  phase: ConversationPhase = 'idle';
  phase_settled = new Deferred<void>();
  /** Sends that this process works on now. A repeat waits here, because a row wakes nobody. */
  readonly sends_running = new Map<string, Deferred<void>>();
  /** Answers with an operation ID that are being written now. A repeat waits for the same fate. */
  readonly answers_in_flight = new Map<string, { content: string; fate: Promise<AnswerFate> }>();
  readonly settlement_tasks = new Set<Promise<unknown>>();
  readonly backend_events: (() => Promise<void>)[] = [];
  backend_event_pump: Promise<void> | null = null;
  backend_event_failures = 0;
  reserved_turn: ReservedTurn | null = null;
  running_turn: RunningTurn | null = null;
  last_ended_turn_token: TurnToken | null = null;
  no_turn_fallback: {
    readonly turn: TurnToken;
    readonly timer: ReturnType<typeof setTimeout>;
  } | null = null;
  late_events_turn: TurnToken | null = null;
  last_ended_turn_was_automatic_compaction = false;
  child: BackendChild | null = null;
  /** The selection the current child was started or last set with. Only read while `child` is that child. */
  child_selection: { readonly child: BackendChild; readonly selection: BackendSelection } | null =
    null;
  retained_child_reference: ChildReference | null = null;
  retirement_task: Promise<boolean> | null = null;
  retiring_child: BackendChild | null = null;
  child_event_sink: BackendEventSink | null = null;
  readonly steer_settlements = new Set<Deferred<void>>();
  /** A cancel whose agent did not yet say which steers it left unread. Each wait has a limit. */
  readonly unread_answers = new Set<Promise<void>>();
  /** Cancel commands whose answer can name unread steers. A discarded queue discards those too. */
  readonly cancelled_steers = new Map<string, { answered: Deferred<void>; discard: boolean }>();
  readonly background_tasks_stopped_since_the_agent_last_acted = new Map<string, string>();
  child_is_quarantined = false;
  /** Only the return of the saved session identifier ends 'session_missing'. */
  stop_hold:
    | 'pending'
    | 'publication_failed'
    | 'load_failed'
    | 'session_missing'
    | { interrupted_turn: number }
    | null = null;
  interrupted_session: { process_identity?: string } | null = null;
  /** The saved queue, read again each time. */
  get held_prompts(): readonly Message[] {
    return this.#messages.queue();
  }
  get all_held_prompts(): readonly Message[] {
    return this.#messages.whole_queue();
  }
  /** The queue waits for a steer that can still turn out unread, so that no message passes it. */
  get waits_for_steer(): boolean {
    return this.unread_answers.size > 0 || this.#messages.awaits_steer_answer();
  }
  get dispatch_blocked(): boolean {
    return this.moving || this.child_is_quarantined || this.stop_hold !== null;
  }
  recovered_failed_child = false;
  last_session_load_refusal_detail: string | null = null;
  delivery_uncertain = false;
  has_delivered_prompt = false;
  being_killed = false;
  /** Home takes this conversation back, because no agent took its first message. */
  start_taken_back = false;
  /** From the stop for a move until the move ends. */
  moving = false;
  /** The stop for a move waits for the steers that the agent did not read. */
  stop_waits_for_steers = false;
  restart_retired = false;
  /** In memory only: a save gave up, so this conversation refuses new work until a restart. */
  save_failure: unknown = null;
  model_thinking_shown_at_monotonic = 0;
  readonly #messages: SavedMessages;
  constructor(record: ConversationRecord, messages: SavedMessages) {
    this.record = record;
    this.#messages = messages;
    this.phase_settled.resolve();
  }
}
/**
 * The runtime holds work that a stop would interrupt: a lock, a turn, a waiting or in-flight
 * message, a steer, driver events still to apply, a fenced child or a settlement. Updates and
 * workspace checks both ask this one question.
 */
export function state_holds_work_in_flight(
  state: ConversationState,
  { has_unsettled_messages = true } = {},
): boolean {
  return !!(
    state.lock.locked ||
    state.phase !== 'idle' ||
    state.reserved_turn ||
    state.running_turn ||
    state.sends_running.size ||
    state.steer_settlements.size ||
    state.unread_answers.size ||
    state.backend_event_pump ||
    state.backend_events.length ||
    state.dispatch_blocked ||
    state.settlement_tasks.size ||
    // Each of these two reads the database.
    (has_unsettled_messages && (state.held_prompts.length || state.waits_for_steer))
  );
}
export function same_turn(left: TurnToken | null, right: TurnToken | null): boolean {
  return (
    left !== null &&
    right !== null &&
    left.conversation_id === right.conversation_id &&
    left.turn_number === right.turn_number
  );
}
export function cancel_no_turn_fallback(state: ConversationState): void {
  if (state.no_turn_fallback !== null) clearTimeout(state.no_turn_fallback.timer);
  state.no_turn_fallback = null;
}
export function set_phase(state: ConversationState, phase: ConversationPhase): void {
  state.phase = phase;
  if (phase === 'idle' || phase === 'running') {
    state.phase_settled.resolve();
  } else if (state.phase_settled.settled) {
    state.phase_settled = new Deferred<void>();
  }
}
export function own_settlement<T>(state: ConversationState, task: Promise<T>): Promise<T> {
  state.settlement_tasks.add(task);
  void task.finally(() => state.settlement_tasks.delete(task)).catch(() => {});
  return task;
}

/** Upkeep never renews its own automatic-compaction eligibility. */
export function turn_is_maintenance(running: RunningTurn): boolean {
  return running.automatic_compaction || running.memory_notice_only;
}

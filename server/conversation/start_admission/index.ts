/** Admission owns pending launch reservations, independently of running turns. */
import type { ReadSql, TransactionSql } from '../../core/database/contracts.ts';
import type { ChildReference, TurnToken } from '../backends/contracts.ts';
import {
  AUTOMATIC_START_INTERVAL_SECONDS,
  LONG_PLACE_HOLD_SECONDS,
  MAX_AUTOMATIC_STARTS,
  SLOWEST_PACE_SECONDS,
  STILL_ASKS_SECONDS,
} from './config.ts';
import type {
  AdmissionDatabase,
  ReservationPhase,
  StartRequest,
  StartSnapshot,
  UserDecisionStart,
  WorkClass,
} from './contracts.ts';

interface Reservation {
  request: StartRequest;
  active: boolean;
  uncertain: boolean;
  turn: TurnToken | null;
  source: object | null;
  phase: ReservationPhase;
  permit: string | null;
  managed: boolean;
  /** Its message goes to a program that runs. */
  needs_no_place: boolean;
  from_user: boolean;
  waited_for_machine: boolean;
  /** Its command is in the mailbox, and the machine did not fetch it yet. */
  in_mailbox: boolean;
  eligible_order: number | null;
  asked: number;
  asked_at: number;
  asks_each: number;
  held_since: number;
  long_hold_logged: boolean;
}
function reservation(request: StartRequest): Reservation {
  return {
    request,
    active: false,
    uncertain: false,
    turn: null,
    source: null,
    phase: 'eligible',
    permit: null,
    managed: false,
    needs_no_place: false,
    from_user: false,
    waited_for_machine: false,
    in_mailbox: false,
    eligible_order: null,
    asked: 0,
    asked_at: -Infinity,
    asks_each: 0,
    held_since: 0,
    long_hold_logged: false,
  };
}
/** Each saved start with the start command of its own program, while the machine did not finish it. */
const BOUND_OPEN_STARTS =
  'automatic_start_bindings b JOIN executor_commands c ON c.conversation_id=b.conversation_id ' +
  'AND c.executor_incarnation=b.executor_incarnation AND c.child_id=b.child_id ' +
  "AND c.state IN ('waiting','delivered') AND c.operation='start'";
/** The state of a start command that the machine did not finish, or null. */
export function open_start_command(sql: ReadSql, conversation_id: string): string | null {
  return (
    sql.get<{ state: string }>(
      "SELECT state FROM executor_commands WHERE conversation_id=? AND state IN ('waiting','delivered') AND operation='start'",
      [conversation_id],
    )?.state ?? null
  );
}
/** Who goes first in the line. */
function rank(entry: Reservation): number {
  return entry.from_user ? 0 : entry.request.work_class === 'supervisor' ? 1 : 2;
}
/** What a place that is still taken waits for. */
function hold_reason(entry: Reservation, reachable: boolean): string {
  if (!reachable) return 'its machine is away';
  if (entry.in_mailbox) return 'the machine did not fetch its command from the mailbox';
  if (entry.uncertain) return 'the delivery of its message is uncertain';
  if (entry.phase === 'attempted') return 'the agent shows no activity yet';
  return 'its message has not reached the agent program';
}
function turn_key(turn: TurnToken): string {
  return JSON.stringify([turn.conversation_id, turn.turn_number]);
}

export class AutomaticStartAdmission {
  readonly limit: number;
  readonly #clock: () => number;
  readonly #turn_is_over: (turn: TurnToken) => boolean;
  readonly #requests = new Map<string, Reservation>();
  readonly #destinations = new Map<string, Map<string, Reservation>>();
  readonly #turn_destinations = new Map<string, string>();
  readonly #next_start = new Map<string, number>();
  readonly #last_permit = new Map<string, string>();
  readonly #observed_turns = new Map<string, number>();
  #eligibility_sequence = 0;
  #ask_sequence = 0;
  /** The host tells which machines are present before the first start. */
  #reachable: (destination: string) => boolean = () => true;
  constructor(
    options: {
      limit?: number;
      clock?: () => number;
      turn_is_over?: (turn: TurnToken) => boolean;
    } = {},
  ) {
    this.limit = options.limit ?? MAX_AUTOMATIC_STARTS;
    if (this.limit < 2)
      throw new Error('Automatic starts need a Worker slot and a supervisor slot');
    this.#clock = options.clock ?? (() => performance.now() / 1000);
    this.#turn_is_over = options.turn_is_over ?? (() => false);
  }
  configure_destinations(reachable: (destination: string) => boolean): void {
    this.#reachable = reachable;
  }
  is_reachable(destination: string): boolean {
    return this.#reachable(destination);
  }
  #members(destination: string): Reservation[] {
    return [...(this.#destinations.get(destination)?.values() ?? [])];
  }
  #put(entry: Reservation): Reservation {
    if (!this.#reachable(entry.request.destination)) entry.waited_for_machine = true;
    this.#requests.set(entry.request.identity, entry);
    let members = this.#destinations.get(entry.request.destination);
    if (!members) this.#destinations.set(entry.request.destination, (members = new Map()));
    members.set(entry.request.identity, entry);
    if (entry.turn) this.#turn_destinations.set(turn_key(entry.turn), entry.request.destination);
    return entry;
  }
  #remove(identity: string): Reservation | undefined {
    const entry = this.#requests.get(identity);
    if (!entry) return;
    this.#requests.delete(identity);
    const members = this.#destinations.get(entry.request.destination)!;
    members.delete(identity);
    this.#forget_turn(entry.turn, entry.request.destination);
    if (!members.size) this.#destinations.delete(entry.request.destination);
    return entry;
  }
  #forget_turn(turn: TurnToken | null, destination: string): void {
    if (
      turn &&
      !this.#members(destination).some(
        (entry) => entry.turn && turn_key(entry.turn) === turn_key(turn),
      )
    )
      this.#turn_destinations.delete(turn_key(turn));
  }
  #for_turn(turn: TurnToken): Reservation[] {
    const destination = this.#turn_destinations.get(turn_key(turn));
    return destination === undefined
      ? []
      : this.#members(destination).filter(
          (entry) => entry.turn && turn_key(entry.turn) === turn_key(turn),
        );
  }
  #mark_eligible(entry: Reservation): void {
    if (entry.eligible_order === null && this.#reachable(entry.request.destination))
      entry.eligible_order = ++this.#eligibility_sequence;
  }
  /**
   * The one rule that gives a place back: a start with a turn holds it while that turn is open,
   * also when its machine is away. So no way to end a turn has to remember the place. A start
   * without a turn sent nothing yet, and needs its machine.
   */
  #refresh(destination?: string): void {
    const members =
      destination === undefined ? this.#requests.values() : this.#members(destination);
    for (const entry of members) {
      const reachable = this.#reachable(entry.request.destination);
      const holds_turn = entry.active && entry.turn !== null;
      if (holds_turn ? this.#turn_is_over(entry.turn!) : !reachable) {
        if (!reachable) entry.waited_for_machine = true;
        entry.active = false;
        entry.eligible_order = null;
      } else if (entry.phase === 'eligible') this.#mark_eligible(entry);
      if (entry.active) this.#log_long_hold(entry);
    }
  }
  /** Only a line in the log. Time alone never proves that a start is over. */
  #log_long_hold(entry: Reservation): void {
    const held = this.#clock() - entry.held_since;
    if (entry.long_hold_logged || held < LONG_PLACE_HOLD_SECONDS) return;
    entry.long_hold_logged = true;
    const turn = entry.turn
      ? `${entry.turn.conversation_id} turn=${entry.turn.turn_number}`
      : 'none yet';
    console.error(
      `a start place is taken for ${Math.round(held / 60)} minutes: ${hold_reason(entry, this.#reachable(entry.request.destination))} ` +
        `(start=${entry.request.identity} class=${entry.request.work_class} ` +
        `machine=${entry.request.destination} conversation=${turn})`,
    );
  }
  /**
   * It asked since the last pass of this asker, or lately for its own pace, because passes can be
   * slow. One that cannot go stops asking, and then holds up nobody.
   */
  #still_waits(entry: Reservation, last_ask: number): boolean {
    return (
      !entry.active &&
      entry.eligible_order !== null &&
      (entry.asked > last_ask ||
        this.#clock() - entry.asked_at < Math.max(STILL_ASKS_SECONDS, 2 * entry.asks_each))
    );
  }
  /** The User's decisions go first, then supervisors, then Workers, and the oldest of each. */
  #line_lets(entries: Reservation[], members: Reservation[], last_ask: number): boolean {
    const destination = entries[0]!.request.destination;
    const active = new Map(
      members.filter((entry) => entry.active).map((entry) => [entry.permit, entry]),
    );
    if (this.#clock() < (this.#next_start.get(destination) ?? -Infinity)) return false;
    // Each machine keeps its last start slot for a supervisor. Decisions of the User can bring the
    // Workers above their share, and do not take that slot either.
    const worker_slots = this.limit - 1;
    const workers = [...active.values()].filter(
      (entry) => entry.request.work_class === 'worker',
    ).length;
    const workers_full = workers >= worker_slots;
    if (Math.min(workers, worker_slots) + (active.size - workers) >= this.limit) return false;
    if (workers_full && entries.every((entry) => entry.request.work_class === 'worker'))
      return false;
    const first = Math.min(...entries.map(rank));
    const order = Math.min(...entries.map((entry) => entry.eligible_order ?? Infinity));
    return !members.some(
      (entry) =>
        this.#still_waits(entry, last_ask) &&
        // A Worker that cannot take the kept slot does not hold it back.
        !(workers_full && entry.request.work_class === 'worker') &&
        (rank(entry) < first || (rank(entry) === first && entry.eligible_order! < order)),
    );
  }
  #entries(identities: Iterable<string | null>): Reservation[] {
    return [...identities].flatMap((identity) => {
      const entry = identity === null ? undefined : this.#requests.get(identity);
      return entry ? [entry] : [];
    });
  }
  mark_eligible(identities: Iterable<string | null>): void {
    for (const entry of this.#entries(identities)) {
      if (entry.phase === 'queued' || entry.phase === 'eligible') {
        entry.phase = 'eligible';
        this.#mark_eligible(entry);
      }
    }
  }
  register_queued(request: StartRequest, decision?: UserDecisionStart): void {
    if (!this.#requests.has(request.identity)) this.#put(reservation(request));
    this.#set_decision(request.identity, decision);
    this.queue(request.identity);
    this.#requests.get(request.identity)!.managed = false;
  }
  /** The caller judges its latest decision, which can be newer than the wait of this entry. */
  #set_decision(identity: string, decision: UserDecisionStart | undefined): void {
    if (decision === undefined) return;
    for (const entry of this.#entries([identity])) {
      entry.from_user = true;
      entry.waited_for_machine = decision.waited_for_machine;
    }
  }
  /** A held message brings this decision. It also waited if its machine was away in the line. */
  user_decided(identity: string | null, decision: UserDecisionStart): void {
    for (const entry of this.#entries([identity])) {
      entry.from_user = true;
      entry.waited_for_machine ||= decision.waited_for_machine;
    }
  }
  /** The User wrote to this conversation. The messages that wait there go with his. */
  user_wrote(identities: Iterable<string | null>): void {
    for (const entry of this.#entries(identities)) {
      entry.from_user = true;
      entry.waited_for_machine = false;
    }
  }
  /**
   * Take a turn in the line now, before the others of this pass ask. Only once: from then on the
   * start asks for itself, so one that cannot go holds up nobody.
   */
  join_line(request: StartRequest, decision: UserDecisionStart): void {
    if (this.#requests.has(request.identity)) return;
    const entry = this.#put(reservation(request));
    this.#set_decision(request.identity, decision);
    entry.asked = ++this.#ask_sequence;
    entry.asked_at = this.#clock();
    this.#mark_eligible(entry);
  }
  try_start(request: StartRequest, decision?: UserDecisionStart): boolean {
    let entry = this.#requests.get(request.identity) ?? this.#put(reservation(request));
    // The agent moved to another machine while it waited.
    if (!entry.active && entry.request.destination !== request.destination) {
      this.#remove(request.identity);
      entry = this.#put(reservation(request));
    }
    this.#set_decision(request.identity, decision);
    return (
      entry.phase !== 'queued' && entry.phase !== 'failed' && this.#admit_group([request.identity])
    );
  }
  #admit_group(identities: Iterable<string>): boolean {
    const entries = this.#entries(identities);
    if (entries.every((entry) => entry.needs_no_place)) return true;
    const destination = entries[0].request.destination;
    if (entries.some((entry) => entry.request.destination !== destination))
      throw new Error('One start group cannot span destinations');
    this.#refresh(destination);
    const members = this.#members(destination);
    // An ask while the machine is away counts too, so the order is known when it returns.
    const last_ask = Math.max(...entries.map((entry) => entry.asked));
    const ask = ++this.#ask_sequence;
    for (const entry of entries) {
      if (entry.asked)
        entry.asks_each = Math.min(this.#clock() - entry.asked_at, SLOWEST_PACE_SECONDS);
      entry.asked = ask;
      entry.asked_at = this.#clock();
      if (!entry.active) this.#mark_eligible(entry);
    }
    if (!entries.every((entry) => this.#reachable(entry.request.destination))) return false;
    let permit = entries.find((entry) => entry.active)?.permit;
    if (permit === undefined) {
      // A decision of the User does not wait, but it counts, so automatic starts wait for it.
      const at_once = entries.some((entry) => entry.from_user && !entry.waited_for_machine);
      if (!at_once && !this.#line_lets(entries, members, last_ask)) return false;
      permit = entries[0].request.identity;
      this.#last_permit.set(destination, permit);
      this.#next_start.set(destination, this.#clock() + AUTOMATIC_START_INTERVAL_SECONDS);
    }
    for (const entry of entries) {
      this.#take_place(entry, permit ?? null);
      if (entry.phase !== 'attempted') entry.phase = 'preparing';
    }
    return true;
  }
  #take_place(entry: Reservation, permit: string | null): void {
    if (entry.active) return;
    entry.active = true;
    entry.permit = permit;
    entry.held_since = this.#clock();
    entry.long_hold_logged = false;
  }
  /** Let these messages go without a place. One that has to wait after all asks again. */
  pass_without_place(identities: Iterable<string | null>): void {
    for (const entry of this.#entries(identities)) {
      entry.needs_no_place = true;
      entry.active = false;
      entry.permit = null;
      entry.eligible_order = null;
      entry.phase = 'preparing';
    }
  }
  /** The program that took this turn is replaced. The new one counts, and does not wait again. */
  count_replaced_program(turn: TurnToken): void {
    const entries = this.#for_turn(turn).filter((entry) => entry.needs_no_place);
    for (const entry of entries) {
      entry.needs_no_place = false;
      this.#take_place(entry, entries[0]!.request.identity);
    }
  }
  handoff(identity: string | null): void {
    for (const entry of this.#entries([identity])) entry.managed = true;
  }
  #refund(permit: string | null, refundable: boolean, destination: string): void {
    if (
      refundable &&
      permit !== null &&
      this.#last_permit.get(destination) === permit &&
      !this.#members(destination).some((entry) => entry.active && entry.permit === permit)
    ) {
      this.#next_start.set(
        destination,
        Math.min(this.#next_start.get(destination) ?? this.#clock(), this.#clock()),
      );
      this.#last_permit.delete(destination);
    }
  }
  queue(identity: string | null, options: { eligible?: boolean } = {}): void {
    const entry = this.#entries([identity])[0];
    if (!entry) return;
    const permit = entry.permit;
    const refundable = entry.phase === 'preparing';
    if (entry.phase !== 'failed') entry.phase = options.eligible ? 'eligible' : 'queued';
    if (!options.eligible) entry.eligible_order = null;
    else this.#mark_eligible(entry);
    entry.active = false;
    entry.needs_no_place = false;
    entry.permit = null;
    const previous = entry.turn;
    entry.turn = null;
    this.#forget_turn(previous, entry.request.destination);
    entry.source = null;
    entry.uncertain = false;
    entry.managed = true;
    this.#refund(permit, refundable, entry.request.destination);
  }
  reuse_outcome(identity: string | null, options: { queued: boolean }): void {
    const entry = this.#entries([identity])[0];
    if (!entry) return;
    if (options.queued) {
      if (entry.phase !== 'attempted' && !entry.uncertain) this.queue(identity);
    } else if (entry.turn === null && !entry.managed) {
      this.#remove(entry.request.identity);
      this.#refund(entry.permit, entry.phase === 'preparing', entry.request.destination);
    }
  }
  wait_if_unadmitted(identity: string | null): void {
    const entry = this.#entries([identity])[0];
    if (entry && !entry.active && (entry.phase === 'eligible' || entry.phase === 'queued'))
      this.queue(identity);
  }
  begin_queued(identities: Iterable<string | null>): boolean {
    const entries = this.#entries(identities);
    for (const entry of entries) {
      entry.needs_no_place = false;
      if (entry.phase === 'failed') entry.phase = 'queued';
    }
    const keys = entries.map((entry) => entry.request.identity);
    this.mark_eligible(keys);
    return this.#admit_group(keys);
  }
  /** The same order as the line, for callers that let only some of their starts ask at once. */
  priority(identities: Iterable<string | null>): readonly [number, number] {
    const entries = this.#entries(identities);
    const orders = entries.flatMap((entry) =>
      entry.eligible_order === null ? [] : [entry.eligible_order],
    );
    return [
      entries.length ? Math.min(...entries.map(rank)) : 0,
      orders.length ? Math.min(...orders) : this.#eligibility_sequence + 1,
    ];
  }
  transfer(preparation: string, request: StartRequest): boolean {
    const entry = this.#remove(preparation);
    if (!entry) throw new Error('Preparation does not own a reservation');
    if (this.#requests.has(request.identity)) {
      this.#put(entry);
      throw new Error('Actual claim identity already owns a reservation');
    }
    entry.request = request;
    this.#put(entry);
    this.#refresh();
    return entry.active;
  }
  has_requests(identities: Iterable<string | null>): boolean {
    return this.#entries(identities).length > 0;
  }
  attempted(identities: Iterable<string | null>): boolean {
    return this.#entries(identities).some((entry) => entry.phase === 'attempted');
  }
  finish(identity: string): void {
    this.#remove(identity);
  }
  finish_unbound(identity: string, options: { inactive_only?: boolean } = {}): void {
    const entry = this.#requests.get(identity);
    if (entry && entry.turn === null && !entry.managed && (!options.inactive_only || !entry.active))
      this.#remove(identity);
  }
  uncertain(identity: string): void {
    const entry = this.#requests.get(identity);
    if (entry) entry.uncertain = true;
  }
  bind(identities: Iterable<string | null>, turn: TurnToken): void {
    for (const entry of this.#entries(identities)) {
      const previous = entry.turn;
      entry.turn = turn;
      this.#forget_turn(previous, entry.request.destination);
      this.#turn_destinations.set(turn_key(turn), entry.request.destination);
    }
  }
  observe(turn: TurnToken): void {
    for (const entry of this.#for_turn(turn)) this.#remove(entry.request.identity);
  }
  /**
   * A command in the mailbox had its place before it went there. It never waits again: commands
   * go out in order, so one that waits would hold up every start behind it.
   */
  allow_dispatch(turn: TurnToken): boolean {
    const entries = this.#for_turn(turn);
    if (!entries.every((entry) => this.#reachable(entry.request.destination))) return false;
    for (const entry of entries) {
      entry.in_mailbox = false;
      if (!entry.needs_no_place) this.#take_place(entry, entries[0]!.request.identity);
    }
    return true;
  }
  snapshots(): readonly StartSnapshot[] {
    this.#refresh();
    return [...this.#requests.values()].map((entry) => ({
      request: entry.request,
      state:
        entry.phase === 'queued' || (entry.phase === 'failed' && entry.managed)
          ? 'queued'
          : !entry.active
            ? 'deferred'
            : entry.uncertain
              ? 'uncertain'
              : 'active',
      turn: entry.turn,
      permit_identity: entry.active ? entry.permit : null,
    }));
  }
  poll_delay(fallback: number): number {
    this.#refresh();
    return this.#requests.size ? Math.min(fallback, AUTOMATIC_START_INTERVAL_SECONDS) : fallback;
  }
  retain_deferred(prefix: string, identities: ReadonlySet<string>): void {
    for (const [identity, entry] of this.#requests) {
      if (
        identity.startsWith(prefix) &&
        !identities.has(identity) &&
        !entry.active &&
        entry.turn === null &&
        !entry.uncertain &&
        !entry.managed
      )
        this.#remove(identity);
    }
  }
  requests_for(identities: Iterable<string | null>): readonly StartRequest[] {
    return this.#entries(identities).map((entry) => entry.request);
  }
  persist_bindings(database: AdmissionDatabase, turn: TurnToken): void {
    const requests = this.#for_turn(turn).map((entry) => entry.request);
    if (!requests.length) return;
    database.write((tx) =>
      write_bindings(
        tx,
        turn,
        requests.filter(
          (request) =>
            !tx.get(
              'SELECT 1 FROM automatic_start_bindings WHERE identity=? AND work_class=? AND destination=? AND conversation_id=? AND turn_number=?',
              [
                request.identity,
                request.work_class,
                request.destination,
                turn.conversation_id,
                turn.turn_number,
              ],
            ),
        ),
      ),
    );
  }
  /**
   * After a home restart, each start that its machine did not finish has its place again. A
   * message to a program that runs has a row here too, and needs no place.
   */
  restore_open_starts(sql: ReadSql): void {
    for (const turn of sql.all<TurnToken>(
      `SELECT DISTINCT b.conversation_id,b.turn_number FROM ${BOUND_OPEN_STARTS}`,
    ))
      this.restore_bindings(sql, turn);
  }
  restore_bindings(sql: ReadSql, turn: TurnToken): void {
    const requests = sql.all<StartRequest>(
      'SELECT identity,work_class,destination FROM automatic_start_bindings WHERE conversation_id=? AND turn_number=?',
      [turn.conversation_id, turn.turn_number],
    );
    const start =
      sql.get<{ state: string }>(
        `SELECT c.state FROM ${BOUND_OPEN_STARTS} WHERE b.conversation_id=? AND b.turn_number=?`,
        [turn.conversation_id, turn.turn_number],
      )?.state ?? null;
    for (const request of requests)
      if (!this.#requests.has(request.identity))
        this.#put({
          ...reservation(request),
          turn,
          phase: 'attempted',
          managed: true,
          needs_no_place: start === null,
          active: start !== null,
          permit: start === null ? null : requests[0]!.identity,
          held_since: this.#clock(),
          in_mailbox: start === 'waiting',
        });
  }
  accept(database: AdmissionDatabase, turn: TurnToken): void {
    if (this.#observed_turns.get(turn.conversation_id) === turn.turn_number) return;
    const bound = database.read((sql) =>
      sql.get('SELECT 1 FROM automatic_start_bindings WHERE conversation_id=? AND turn_number=?', [
        turn.conversation_id,
        turn.turn_number,
      ]),
    );
    if (bound) this.reject(database, turn);
    else this.observe(turn);
    this.#observed_turns.set(
      turn.conversation_id,
      Math.max(this.#observed_turns.get(turn.conversation_id) ?? 0, turn.turn_number),
    );
  }
  bind_child(database: AdmissionDatabase, turn: TurnToken, child: ChildReference): void {
    for (const entry of this.#for_turn(turn)) entry.in_mailbox = true;
    database.write((tx) =>
      tx.run(
        'UPDATE automatic_start_bindings SET executor_incarnation=?,child_id=? WHERE conversation_id=? AND turn_number=?',
        [child.executor_incarnation, child.child_id, turn.conversation_id, turn.turn_number],
      ),
    );
  }
  reject(database: AdmissionDatabase, turn: TurnToken): void {
    database.write((tx) =>
      tx.run('DELETE FROM automatic_start_bindings WHERE conversation_id=? AND turn_number=?', [
        turn.conversation_id,
        turn.turn_number,
      ]),
    );
    this.observe(turn);
  }
  bind_source(turn: TurnToken, source: object | null): void {
    for (const entry of this.#for_turn(turn)) {
      entry.source = source;
      entry.phase = source === null ? 'preparing' : 'attempted';
    }
  }
  retire_source(database: AdmissionDatabase, source: object): void {
    const turns = new Map(
      [...this.#requests.values()].flatMap((entry) =>
        entry.source === source && entry.turn ? [[turn_key(entry.turn), entry.turn] as const] : [],
      ),
    );
    for (const turn of turns.values()) this.reject(database, turn);
  }
  retire_remote(database: AdmissionDatabase, reference: ChildReference): void {
    const turns = database.read((sql) =>
      sql.all<{ turn_number: number }>(
        'SELECT DISTINCT turn_number FROM automatic_start_bindings WHERE conversation_id=? AND executor_incarnation=? AND child_id=?',
        [reference.conversation_id, reference.executor_incarnation, reference.child_id],
      ),
    );
    for (const { turn_number } of turns)
      this.reject(database, { conversation_id: reference.conversation_id, turn_number });
  }
  settle_ids(database: AdmissionDatabase, identities: Iterable<string | null>): void {
    const keys = [...identities].filter((identity): identity is string => identity !== null);
    if (!keys.length) return;
    database.write((tx) => {
      for (const identity of keys)
        tx.run('DELETE FROM automatic_start_bindings WHERE identity=?', [identity]);
    });
    for (const identity of keys) this.#remove(identity);
  }
  failed_attempt(database: AdmissionDatabase, turn: TurnToken): void {
    const entries = this.#for_turn(turn);
    if (entries.some((entry) => entry.phase === 'attempted')) {
      for (const entry of entries) entry.uncertain = true;
      this.#refresh();
      return;
    }
    this.settle_ids(
      database,
      entries.map((entry) => entry.request.identity),
    );
    for (const entry of entries)
      this.#put({
        ...entry,
        active: false,
        permit: null,
        turn: null,
        source: null,
        phase: 'failed',
        eligible_order: null,
      });
  }
  failed_sender(database: AdmissionDatabase, identity: string | null): void {
    const entry = this.#entries([identity])[0];
    if (!entry || entry.phase === 'queued') return;
    if (entry.phase === 'attempted') {
      entry.uncertain = true;
      this.#refresh();
    } else this.settle_ids(database, [identity]);
  }
}

/** Called inside the atomic turn reservation, without a second writer. */
export function write_bindings(
  tx: TransactionSql,
  turn: TurnToken,
  requests: readonly StartRequest[],
): void {
  for (const request of requests)
    tx.run(
      'INSERT INTO automatic_start_bindings (identity,work_class,destination,conversation_id,turn_number) VALUES (?,?,?,?,?) ' +
        'ON CONFLICT(identity) DO UPDATE SET conversation_id=excluded.conversation_id,turn_number=excluded.turn_number,executor_incarnation=NULL,child_id=NULL',
      [
        request.identity,
        request.work_class,
        request.destination,
        turn.conversation_id,
        turn.turn_number,
      ],
    );
}

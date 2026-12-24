import type { CancellationOrigin } from '../conversation/cancellations.ts';
/**
 * The mover: the one loop that carries out open needs.
 *
 * Needs say what must happen. The mover decides when: it takes open needs whose outside
 * conditions hold and hands them to delivery. A commit wakes it through the change signal, and a
 * slow timer backs that up. It writes need state only through `needs/data.ts`, and the recipient
 * ledger settles what it sent in the ledger's own write.
 *
 * Steps: each open step opener whose Ticket is ready starts, one per Ticket at a time, taking
 * machines in turn. A step whose opener did not arrive waits as a notice does. A step never
 * waits behind a running turn: the turn's end wakes the mover. A change that stops a live turn
 * leaves a `stopping` step need: the mover interrupts that turn, and the next opener waits until
 * it has stopped.
 *
 * Memory notices: each open memory notice steers into its Ticket's conversation, as that Ticket's
 * one task at a time.
 *
 * Notices: every open notice for one recipient goes in one message, under one submission id. A
 * recipient that a message cannot reach waits, longer each time, and holds up nobody else. Its
 * wait ends early when what the next try depends on changes.
 */
import type { Database, TransactionSql } from '../core/database/contracts.ts';
import type { Clock } from '../core/clock.ts';
import { PlannerError } from '../core/contracts.ts';
import type { ConversationSystem } from '../conversation/contracts.ts';
import {
  PromptDeliveryRefused,
  PromptDeliverySuppressed,
  PromptDeliveryUncertain,
} from '../conversation/contracts.ts';
import { AUTOMATIC_START_INTERVAL_SECONDS } from '../conversation/start_admission/config.ts';
import { text_message_content } from '../conversation/message_content.ts';
import { read_presence } from '../executor/home_presence_store.ts';
import { conversation_machine_id } from '../machines/conversation_machine.ts';
import * as conversation_start from '../runtime/conversation_start.ts';
import {
  ConversationStartAborted,
  conversation_operation_scope,
  observe_conversation_operation,
} from '../runtime/abort.ts';
import { observe_shutdown } from '../conversation/shutdown.ts';
import type { StopOptions } from '../lifecycle/contracts.ts';
import { read_manager } from '../managers/data.ts';
import { manager_lifecycle_lock } from '../managers/service.ts';
import { recipient_lifecycle } from '../message_delivery/data/lifecycles.ts';
import { CHIEF_AGENT_KEY } from '../managers/supervisors.ts';
import { automatic_ticket_admitted } from '../runtime/automatic_work.ts';
import { reviewer_agent_key } from '../agent_identity/data.ts';
import { reviewedStage } from '../shared/agentReviewer.ts';
import { apply } from '../tickets/core/apply.ts';
import * as tickets_data from '../tickets/data/index.ts';
import { tickets_with_copies_due } from '../tickets/data/sent_back_files.ts';
import { copy_sent_back_files } from '../tickets/sent_back_copies.ts';
import * as worker_step_readiness from '../runtime/worker_step_readiness.ts';
import {
  start_ready_worker_step,
  tell_a_worker_it_lost_its_memory,
  user_decision_start,
  type WorkerStepStartOptions,
} from '../runtime/worker_step_start.ts';
import {
  is_command_stage,
  start_ready_command_step,
  type CommandRunTransport,
} from '../runtime/command_step_start.ts';
import { unowned_command_runs } from '../command_runs/home.ts';
import type { NoticeRecipient } from './contracts.ts';
import * as needs from './data.ts';

export const NOTICE_SENDER_LABEL = 'Regular Staff';
/** Each try has a new submission. The recipient keeps one place in the line of starts. */
const NOTICE_PREPARATION_PREFIX = 'notice_preparation:';
/** Waits double from 5 seconds, so the fifth failed start in a row hands the review over. */
const LONGEST_REVIEW_WAIT_SECONDS = 40;

export interface MoverOptions {
  database: Database;
  clock: Clock;
  conversation_system: ConversationSystem;
  /** The lifecycle owner must fence this callback before it releases the database. */
  assert_database_owned: () => void;
  workspace_context: {
    automatic_tickets_created_after?: number;
    db_path: string;
    workspace_root: string | null;
  };
  steps?:
    | (Omit<WorkerStepStartOptions, 'signal' | 'automatic_tickets_created_after'> & {
        /** Carries command stages to their machines. Without it a command stage never starts. */
        command_runs?: CommandRunTransport | null;
      })
    | null;
  before_poll?: () => boolean;
}

function owned_database(database: Database, assert_owned: () => void): Database {
  return {
    read: (work) => {
      assert_owned();
      return database.read(work);
    },
    write: (work, options) => {
      assert_owned();
      return database.write(work, options);
    },
    close: () => {
      throw new Error('the mover does not own database closure');
    },
  };
}

const recipient_key = (recipient: NoticeRecipient) => `${recipient.kind}:${recipient.id}`;

interface NoticeRoute {
  /** The conversation link lock that every send to this recipient takes. */
  readonly lock: string;
  readonly machine_id: string;
  readonly work_class: 'supervisor' | 'worker';
  readonly current: () => string | null;
  readonly send: (current: string | null) => Promise<conversation_start.DeliveredMessage>;
}

const MAY_NOT_HAVE_ARRIVED = 'Its message can have failed to arrive.';

type NoticeOutcome = 'sent' | 'not_sent' | 'no_start_place';

/** An agent that cannot start does not decide, so the Ticket's supervisor takes its review. */
function hand_over_review(
  tx: TransactionSql,
  recipient: NoticeRecipient,
  reason: string,
  now: number,
): void {
  if (recipient.kind !== 'reviewer') return;
  const reviewer = { kind: recipient.kind, id: recipient.id };
  const { ticket_id } = reviewedStage(recipient.id);
  if (!tx.get('SELECT 1 FROM tickets WHERE id=?', [ticket_id])) return;
  apply(tx, 'review_handed_over', ticket_id, { reviewer, reason, now });
}

/** Send one notice submission. A failure at any place returns its notices to wait. */
async function deliver_notices(
  submission: needs.NoticeSubmission,
  options: MoverOptions & { signal: AbortSignal },
): Promise<NoticeOutcome> {
  try {
    return await send_submission(submission, options);
  } catch (error) {
    if (!options.signal.aborted && !(error instanceof ConversationStartAborted))
      owned_database(options.database, options.assert_database_owned).write((tx) => {
        const now = options.clock.nowUnix();
        const wait = needs.submission_failed(tx, submission.submission_id, now);
        const hand_over = (reason: string) =>
          hand_over_review(tx, submission.recipient, reason, now);
        // Another try of the same choice fails too, such as one whose model is turned off now.
        if (error instanceof PlannerError && error.code !== 'retry_later') hand_over(error.message);
        else if (wait === null) hand_over(MAY_NOT_HAVE_ARRIVED);
        else if (!(error instanceof PlannerError) && wait > LONGEST_REVIEW_WAIT_SECONDS)
          hand_over(
            `It could not start. ${error instanceof Error ? error.message : String(error)}`,
          );
      });
    throw error;
  }
}

/**
 * Fates that delivery settles in its ledger reach the needs from there. The mover settles only
 * what never reached the ledger: a refused start, and a recipient that is gone.
 */
async function send_submission(
  submission: needs.NoticeSubmission,
  options: MoverOptions & { signal: AbortSignal },
): Promise<NoticeOutcome> {
  const { conversation_system, clock, signal } = options;
  const database = owned_database(options.database, options.assert_database_owned);
  const now = () => clock.nowUnix();
  const check = () => {
    if (signal.aborted) throw new ConversationStartAborted();
    options.assert_database_owned();
  };
  conversation_start.configure_conversation_start(database, {
    ...options.workspace_context,
    execution_refusal: (sql, ticket) =>
      conversation_start.configured_ticket_execution_refusal(database, sql, ticket),
  });
  const recipient = submission.recipient;
  const content = text_message_content(submission.message);
  const common = {
    sender_label: NOTICE_SENDER_LABEL,
    mode: 'steer' as const,
    signal,
    sender_message_id: submission.submission_id,
  };
  const created_conversation_id = conversation_start.new_conversation_id();
  let route: NoticeRoute;
  try {
    if (recipient.kind === 'ticket') {
      const ticket = database.read((sql) => tickets_data.read_ticket(sql, recipient.id));
      route = {
        lock: `ticket:${recipient.id}`,
        machine_id: ticket.machine_id,
        work_class: 'worker',
        current: () =>
          database.read((sql) => tickets_data.read_ticket(sql, recipient.id)).conversation_id,
        send: (current) =>
          conversation_start.send_to_ticket_conversation(
            conversation_system,
            database,
            recipient.id,
            content,
            {
              ...common,
              conversation_id: current,
              created_conversation_id,
              now: now(),
            },
          ),
      };
    } else if (recipient.kind === 'reviewer') {
      const { ticket_id, agent } = reviewedStage(recipient.id);
      const agent_key = reviewer_agent_key(recipient.id);
      const ticket = database.read((sql) => tickets_data.read_ticket(sql, ticket_id));
      route = {
        lock: `agent:${agent_key}`,
        machine_id: ticket.machine_id,
        work_class: 'worker',
        current: () => conversation_start.read_agent_conversation(database, agent_key),
        send: (current) =>
          conversation_start.send_to_agent_conversation(
            conversation_system,
            database,
            agent_key,
            content,
            conversation_start.reviewer_resolve(database, ticket, agent),
            {
              ...common,
              conversation_id: current,
              created_conversation_id,
            },
          ),
      };
    } else {
      let agent_key: string;
      let resolved: ReturnType<typeof conversation_start.agent_resolve>;
      if (recipient.kind === 'manager') {
        const item = database.read((sql) => read_manager(sql, recipient.id).item);
        if (item.archived_at !== null) {
          database.write((tx) =>
            needs.settle_submission(tx, submission.submission_id, 'delivered', now()),
          );
          return 'not_sent';
        }
        agent_key = item.manager_agent_key;
        resolved = conversation_start.manager_resolve(database, item);
      } else {
        agent_key = CHIEF_AGENT_KEY;
        resolved = conversation_start.agent_resolve(database);
      }
      const required_manager_id = recipient.kind === 'manager' ? recipient.id : null;
      route = {
        lock: `agent:${agent_key}`,
        machine_id: resolved.machine_id,
        work_class: 'supervisor',
        current: () => conversation_start.read_agent_conversation(database, agent_key),
        send: (current) =>
          conversation_start.send_to_agent_conversation(
            conversation_system,
            database,
            agent_key,
            content,
            resolved,
            {
              ...common,
              conversation_id: current,
              created_conversation_id,
              required_manager_id,
            },
          ),
      };
    }
  } catch (error) {
    if (error instanceof PlannerError && error.code === 'not_found') {
      database.write((tx) =>
        needs.settle_submission(tx, submission.submission_id, 'delivered', now()),
      );
      return 'not_sent';
    }
    // Saved settings name a backend this build lacks. The notices wait for a new choice.
    if (
      recipient.kind !== 'reviewer' &&
      error instanceof PlannerError &&
      error.message === 'unknown agent backend'
    ) {
      database.write((tx) => needs.submission_failed(tx, submission.submission_id, now()));
      return 'not_sent';
    }
    throw error;
  }
  const starts = conversation_system.start_admission;
  const preparation = NOTICE_PREPARATION_PREFIX + recipient_key(submission.recipient);
  let admitted_start = false;
  let offered = false;
  return observe_conversation_operation(
    () =>
      conversation_start.conversation_link_lock(route.lock).run(async () => {
        check();
        // A recipient that is about to stop refuses every message. Its notices wait: it can stay.
        if (database.read((sql) => recipient_lifecycle(sql, recipient).retiring)) {
          database.write(
            (tx) => needs.return_submission(tx, submission.submission_id, now(), { wait: 'short' }),
            { changeSignal: 'silent' },
          );
          return 'not_sent';
        }
        // Older machine code would start the agent as the Ticket's Worker. The review waits for
        // the machine's update.
        if (
          recipient.kind === 'reviewer' &&
          database.read((sql) => read_presence(sql, route.machine_id))?.lease?.starts_reviewers !==
            true
        ) {
          database.write(
            (tx) => needs.return_submission(tx, submission.submission_id, now(), { wait: 'short' }),
            { changeSignal: 'silent' },
          );
          return 'not_sent';
        }
        const current = route.current();
        if (starts !== undefined) {
          const destination =
            current === null
              ? route.machine_id
              : (database.read((sql) => conversation_machine_id(sql, current)) ?? route.machine_id);
          const request = {
            identity: submission.submission_id,
            work_class: route.work_class,
            destination,
          };
          const program_runs =
            current !== null &&
            (await observe_conversation_operation(
              () => conversation_system.agent_program_runs(current),
              signal,
            ));
          check();
          // It needs no place now. If the program stops before delivery, the message asks for one.
          if (program_runs) starts.register_queued(request);
          else if (!starts.try_start({ ...request, identity: preparation })) {
            const offline = !starts.is_reachable(destination);
            if (offline) starts.finish_unbound(preparation);
            database.write(
              (tx) =>
                needs.return_submission(
                  tx,
                  submission.submission_id,
                  now(),
                  offline ? { wait: 'short' } : {},
                ),
              { changeSignal: 'silent' },
            );
            return offline ? 'not_sent' : 'no_start_place';
          } else starts.transfer(preparation, request);
          admitted_start = true;
        }
        const delivered = await route.send(current);
        check();
        offered = true;
        const fate = delivered.fate;
        if (fate instanceof PromptDeliveryRefused || fate instanceof PromptDeliverySuppressed)
          starts?.finish(submission.submission_id);
        else if (fate instanceof PromptDeliveryUncertain)
          starts?.uncertain(submission.submission_id);
        // The ledger settles a fate it recorded. These settle again harmlessly.
        if (fate instanceof PromptDeliveryRefused || fate instanceof PromptDeliverySuppressed) {
          const refusal =
            fate instanceof PromptDeliveryRefused &&
            conversation_start.refusal_words(
              database,
              delivered.conversation_id ?? created_conversation_id,
              fate,
            );
          database.write((tx) => {
            needs.settle_submission(tx, submission.submission_id, 'refused', now());
            if (refusal) hand_over_review(tx, recipient, refusal, now());
          });
          return 'not_sent';
        }
        if (fate instanceof PromptDeliveryUncertain) {
          database.write((tx) => {
            needs.settle_submission(tx, submission.submission_id, 'uncertain', now());
            hand_over_review(tx, recipient, MAY_NOT_HAVE_ARRIVED, now());
          });
          return 'not_sent';
        }
        return 'sent';
      }, signal),
    signal,
  ).finally(() => {
    if (admitted_start && !offered) starts?.finish_unbound(submission.submission_id);
  });
}

export class Mover {
  private readonly options: MoverOptions;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private timer_due = 0;
  private started = false;
  private stopped = false;
  private pass: Promise<string[]> | undefined;
  private rerun = false;
  private interval = 0;
  /** Deliveries in progress, by recipient. One recipient takes one message at a time. */
  private readonly in_flight = new Map<string, Promise<unknown>>();
  /** Stops already sent to a command run, by attempt. A home restart sends them again. */
  private readonly command_stops_sent = new Set<string>();
  /** The machine the last step started on, so the next pass starts on another one first. */
  private last_destination: string | null = null;
  /** What the next try of each waiting recipient depends on, as the last pass read it. */
  private waiting = new Map<string, string>();
  /** The last error logged for each recipient. The same one is not logged again until a send. */
  private readonly logged_errors = new Map<string, string>();
  private readonly controllers = new Map<string, AbortController>();
  private readonly actual = new Set<Promise<void>>();
  private readonly tasks = new Set<Promise<unknown>>();
  private closing: Promise<void> | undefined;
  private shutdown_settlement: Promise<void> | undefined;

  constructor(options: MoverOptions) {
    this.options = options;
    options.database.write((tx) => needs.release_unsent_submissions(tx), {
      changeSignal: 'silent',
    });
  }
  /**
   * One pass: stop the turns that changes asked to stop, start every ready step, and offer every
   * recipient with open notices one message. Returns the Tickets and submissions it started.
   * Steps run on after the pass returns; `drain` waits for them.
   */
  poll_once(): Promise<string[]> {
    this.options.assert_database_owned();
    if (this.stopped || this.options.before_poll?.()) return Promise.resolve([]);
    if (this.pass) return this.pass;
    const admission = this.options.conversation_system.write_admission?.lease('save');
    if (admission && !admission.admitted) {
      admission.release();
      return Promise.resolve([]);
    }
    this.pass = Promise.resolve()
      .then(() => this.poll_admitted())
      .finally(() => {
        admission?.release();
        this.pass = undefined;
      });
    return this.pass;
  }
  private async poll_admitted(): Promise<string[]> {
    if (this.stopped) return [];
    this.end_waits();
    const started: string[] = [];
    if (this.options.steps) {
      await this.stop_turns();
      await this.stop_unowned_command_runs();
      this.copy_sent_back_files();
      started.push(...this.start_steps());
      try {
        this.send_memory_notices();
      } catch (error) {
        console.error('memory notices could not be sent', error);
      }
    }
    return [...started, ...this.send_notices()];
  }
  /** End each wait whose cause may be gone, such as after a new model choice or a delivery. */
  private end_waits(): void {
    const { database, clock } = this.options;
    const last = this.waiting;
    this.waiting = new Map();
    for (const recipient of database.read((sql) =>
      needs.waiting_recipients(sql, clock.nowUnix()),
    )) {
      const key = recipient_key(recipient);
      // A try that is not over can still change the conversation: a refused new one is let go.
      if (this.in_flight.has(key)) continue;
      if ((last.get(key) ?? recipient.depends_on) === recipient.depends_on)
        this.waiting.set(key, recipient.depends_on);
      else database.write((tx) => needs.end_wait(tx, recipient), { changeSignal: 'silent' });
    }
  }
  private async stop_turns(): Promise<void> {
    const { database, conversation_system } = this.options;
    for (const stop of database.read(needs.stopping_turns)) {
      if (this.stopped) return;
      // One stop that fails stays for the next pass, and holds up only its own Ticket.
      try {
        const { turn_number, ...origin }: CancellationOrigin & { turn_number?: number } =
          stop.turn_stop_origin === null
            ? { reason: 'ticket_step_stopped', subsystem: 'worker_mover' }
            : JSON.parse(stop.turn_stop_origin);
        // The stop ends the turn that ran when the decision was made. The next step's opener can
        // go before the stop is done, and a turn that it started is left running.
        if (
          stop.conversation_id !== null &&
          (await conversation_system.is_running(stop.conversation_id))
        )
          await conversation_system.interrupt(
            stop.conversation_id,
            origin,
            ...(turn_number === undefined ? [] : [turn_number]),
          );
        database.write((tx) => needs.turn_stopped(tx, stop.need_key));
      } catch (error) {
        console.error(`a turn could not be stopped (ticket=${stop.ticket_id})`, error);
      }
    }
  }
  /**
   * Stop every run whose attempt is no longer active, whatever ended the attempt: a send back, a
   * restart, a move, a delete or a proposal that the Worker filed. The run's row stays unfinished
   * until its machine reports the end, and the next step waits for that.
   */
  private async stop_unowned_command_runs(): Promise<void> {
    const transport = this.options.steps?.command_runs;
    if (!transport) return;
    const runs = this.options.database.read(unowned_command_runs);
    const unowned = new Set(runs.map((run) => run.attempt_id));
    for (const attempt_id of this.command_stops_sent)
      if (!unowned.has(attempt_id)) this.command_stops_sent.delete(attempt_id);
    for (const run of runs) {
      if (this.stopped) return;
      if (this.command_stops_sent.has(run.attempt_id)) continue;
      try {
        await transport.stop_command_run(run.machine_id, {
          attempt_id: run.attempt_id,
          ticket_id: run.ticket_id,
        });
        this.command_stops_sent.add(run.attempt_id);
      } catch (error) {
        console.error(`a command run could not be stopped (ticket=${run.ticket_id})`, error);
      }
    }
  }
  /** The next round of each of these Tickets waits for its copies. The write at the end wakes the mover. */
  private copy_sent_back_files(): void {
    const { database, clock, workspace_context, conversation_system } = this.options;
    for (const ticket_id of database.read(tickets_with_copies_due)) {
      const key = `sent_back_files:${ticket_id}`;
      if (this.in_flight.has(key)) continue;
      const work = copy_sent_back_files(
        owned_database(database, this.options.assert_database_owned),
        workspace_context.db_path,
        this.options.steps?.upload_service,
        ticket_id,
        () => clock.nowUnix(),
        (write) =>
          conversation_system.write_admission.lease('save', async (admitted) => {
            if (admitted) write();
          }),
      );
      this.in_flight.set(key, work);
      this.tasks.add(work);
      void work
        .catch((error) => {
          if (!this.stopped)
            console.error(
              `files of a sent back proposal were not copied (ticket=${ticket_id})`,
              error,
            );
        })
        .finally(() => {
          this.in_flight.delete(key);
          this.tasks.delete(work);
        });
    }
  }
  private ready_ticket_ids(destinations: Map<string, string>): string[] {
    const database = this.options.database;
    return database.read((sql) => {
      let ready = needs.open_step_tickets(sql, this.options.clock.nowUnix()).filter((id) => {
        try {
          const ticket = tickets_data.read_ticket(sql, id);
          if (
            conversation_start.configured_ticket_execution_refusal(database, sql, ticket) !== null
          )
            return false;
          if (
            !worker_step_readiness.is_ready_for_worker_step(sql, ticket, {
              worker_type_definition: ticket.workflow,
            })
          )
            return false;
          destinations.set(id, ticket.machine_id);
          return true;
        } catch (error) {
          if (error instanceof PlannerError && error.code === 'not_found') return false;
          throw error;
        }
      });
      const starts = this.options.conversation_system.start_admission;
      if (starts) {
        starts.retain_deferred(
          'worker-preparation:',
          new Set(ready.map((id) => `worker-preparation:${id}`)),
        );
        // Decisions of the User that waited for their machine go in front of this pass.
        for (const id of ready) {
          const decision = user_decision_start(sql, tickets_data.read_ticket(sql, id));
          if (decision?.waited_for_machine)
            starts.join_line(
              {
                identity: `worker-preparation:${id}`,
                work_class: 'worker',
                destination: destinations.get(id)!,
              },
              decision,
            );
        }
        ready.sort(
          (left, right) =>
            starts.priority([`worker-preparation:${left}`])[1] -
            starts.priority([`worker-preparation:${right}`])[1],
        );
      }
      const groups = new Map<string, string[]>();
      for (const id of ready) {
        const group = groups.get(destinations.get(id)!) ?? [];
        group.push(id);
        groups.set(destinations.get(id)!, group);
      }
      let order = [...groups.keys()];
      const previous = this.last_destination === null ? -1 : order.indexOf(this.last_destination);
      if (previous >= 0) order = [...order.slice(previous + 1), ...order.slice(0, previous + 1)];
      ready = [];
      while (order.length) {
        const destination = order.shift()!;
        const group = groups.get(destination)!;
        ready.push(group.shift()!);
        if (group.length) order.push(destination);
      }
      return ready;
    });
  }
  private start_steps(): string[] {
    const destinations = new Map<string, string>();
    return this.ready_ticket_ids(destinations).filter((id) =>
      this.run_ticket_task(id, destinations.get(id)!, 'step'),
    );
  }
  send_memory_notices(): string[] {
    return this.options.database.read(needs.open_memory_notice_tickets).filter((id) => {
      const machine = this.options.database.read(
        (sql) =>
          sql.get<{ machine_id: string }>('SELECT machine_id FROM tickets WHERE id=?', [id])
            ?.machine_id,
      );
      return machine !== undefined && this.run_ticket_task(id, machine, 'memory');
    });
  }
  /** One task per Ticket at a time. It runs on after the pass; `drain` waits for it. */
  private run_ticket_task(
    ticket_id: string,
    destination: string,
    task: 'step' | 'memory',
  ): boolean {
    const key = `ticket:${ticket_id}`;
    const steps = this.options.steps!;
    const created_after = this.options.workspace_context.automatic_tickets_created_after;
    if (this.stopped || this.in_flight.has(key)) return false;
    if (
      !this.options.database.read((sql) => automatic_ticket_admitted(sql, ticket_id, created_after))
    )
      return false;
    const controller = new AbortController();
    const operations = conversation_operation_scope(controller.signal);
    this.controllers.set(key, controller);
    const options = {
      ...steps,
      automatic_tickets_created_after: created_after,
      signal: controller.signal,
    };
    const work = Promise.resolve().then<unknown>(() =>
      task === 'memory'
        ? tell_a_worker_it_lost_its_memory(ticket_id, options)
        : this.options.database.read((sql) =>
              is_command_stage(tickets_data.read_ticket(sql, ticket_id)),
            )
          ? start_ready_command_step(ticket_id, options)
          : start_ready_worker_step(ticket_id, options),
    );
    this.in_flight.set(key, work);
    this.tasks.add(work);
    this.last_destination = destination;
    const actual = work
      .then(
        () => {},
        () => {},
      )
      .then(() => operations.settled());
    this.actual.add(actual);
    void actual.finally(() => this.actual.delete(actual)).catch(() => {});
    void work
      .catch((error) => {
        if (error instanceof ConversationStartAborted) return;
        console.error(
          `worker step task ended in an unhandled failure (ticket=${ticket_id})`,
          error,
        );
      })
      .finally(() => {
        this.in_flight.delete(key);
        this.controllers.delete(key);
        this.tasks.delete(work);
      });
    return true;
  }
  async drain(): Promise<void> {
    const results = await Promise.allSettled([...this.tasks]);
    for (const result of results)
      if (result.status === 'rejected' && !(result.reason instanceof ConversationStartAborted))
        throw result.reason;
  }
  private send_notices(): string[] {
    const { database, clock, conversation_system } = this.options;
    const read_options = {
      now: clock.nowUnix(),
      automatic_tickets_created_after:
        this.options.workspace_context.automatic_tickets_created_after,
    };
    const starts = conversation_system.start_admission;
    const sending = [...this.in_flight.keys()].filter(
      (key) => !key.startsWith('ticket:') && !key.startsWith('sent_back_files:'),
    ).length;
    let remaining_starts = (starts?.limit ?? Infinity) - sending;
    const submissions: needs.NoticeSubmission[] = [];
    for (const recipient of database.read((sql) => needs.notice_recipients(sql, read_options))) {
      if (this.stopped || remaining_starts <= 0) break;
      if (this.in_flight.has(recipient_key(recipient))) continue;
      const submission = database.write(
        (tx) => needs.claim_notice_submission(tx, recipient, read_options),
        { changeSignal: 'silent' },
      );
      if (submission === null) continue;
      submissions.push(submission);
      remaining_starts -= 1;
    }
    starts?.retain_deferred(
      NOTICE_PREPARATION_PREFIX,
      new Set(
        submissions.map(({ recipient }) => NOTICE_PREPARATION_PREFIX + recipient_key(recipient)),
      ),
    );
    for (const submission of submissions) {
      const delivery = this.deliver(submission);
      this.tasks.add(delivery);
      void delivery
        .catch(() => 'not_sent' as const)
        .then((outcome) => {
          this.tasks.delete(delivery);
          // A finished send can free a start slot, so the mover looks again. One that found no
          // slot frees none: to look again at once would only repeat it.
          if (outcome !== 'no_start_place') this.wake();
          else if (this.started && !this.stopped && !this.pass)
            this.pass_after(AUTOMATIC_START_INTERVAL_SECONDS);
        });
    }
    return submissions.map((submission) => submission.submission_id);
  }
  private deliver(submission: needs.NoticeSubmission): Promise<NoticeOutcome> {
    const key = recipient_key(submission.recipient);
    const controller = new AbortController();
    const operations = conversation_operation_scope(controller.signal);
    this.controllers.set(key, controller);
    const send = () => deliver_notices(submission, { ...this.options, signal: controller.signal });
    // A Manager's notices wait while its lifecycle changes, as every Manager message does.
    const delivery = Promise.resolve().then(() =>
      submission.recipient.kind === 'manager'
        ? observe_conversation_operation(
            () => manager_lifecycle_lock(submission.recipient.id).run(send),
            controller.signal,
          )
        : send(),
    );
    this.in_flight.set(key, delivery);
    const actual = delivery
      .then(
        () => {},
        () => {},
      )
      .then(() => operations.settled());
    this.actual.add(actual);
    void actual.finally(() => this.actual.delete(actual)).catch(() => {});
    return delivery
      .then((outcome) => {
        if (outcome === 'sent') this.logged_errors.delete(key);
        return outcome;
      })
      .catch((error: unknown) => {
        if (error instanceof ConversationStartAborted) throw error;
        if (this.logged_errors.get(key) !== String(error))
          console.error(
            `notice delivery failed (recipient=${key} submission=${submission.submission_id})`,
            error,
          );
        this.logged_errors.set(key, String(error));
        throw error;
      })
      .finally(() => {
        this.in_flight.delete(key);
        this.controllers.delete(key);
      });
  }
  start(interval: number): void {
    this.options.assert_database_owned();
    if (this.started) throw new Error('mover already started');
    if (this.stopped) throw new Error('mover is stopped');
    this.started = true;
    this.interval = interval;
    this.pass_now();
  }
  wake(): void {
    if (!this.started || this.stopped) return;
    if (this.pass) {
      this.rerun = true;
      return;
    }
    this.pass_after(0);
  }
  /** One timer holds the next pass. An earlier one that already waits stays. */
  private pass_after(seconds: number): void {
    const due = performance.now() + seconds * 1000;
    if (this.timer !== undefined) {
      if (this.timer_due <= due) return;
      clearTimeout(this.timer);
    }
    this.timer_due = due;
    this.timer = setTimeout(() => {
      this.timer = undefined;
      this.pass_now();
    }, seconds * 1000);
    this.timer.unref();
  }
  private pass_now(): void {
    void this.poll_once()
      .catch((error: unknown) => {
        if (error instanceof ConversationStartAborted) return;
        console.error('mover pass failed', error);
      })
      .finally(() => {
        if (this.stopped) return;
        if (this.rerun) {
          this.rerun = false;
          this.wake();
        } else {
          this.pass_after(
            this.options.conversation_system.start_admission?.poll_delay(this.interval) ??
              this.interval,
          );
        }
      });
  }
  settled(): Promise<void> {
    return (
      this.shutdown_settlement ??
      Promise.allSettled([
        ...(this.pass ? [this.pass] : []),
        ...this.in_flight.values(),
        ...this.actual,
      ]).then(() => {})
    );
  }
  stop(options: StopOptions): Promise<void> {
    if (this.closing) return this.closing;
    this.stopped = true;
    if (this.timer !== undefined) clearTimeout(this.timer);
    this.shutdown_settlement = Promise.allSettled([
      ...(this.pass ? [this.pass] : []),
      ...this.in_flight.values(),
      ...this.actual,
    ]).then((results) => {
      const failure = results.find(
        (result) =>
          result.status === 'rejected' && !(result.reason instanceof ConversationStartAborted),
      );
      if (failure?.status === 'rejected') throw failure.reason;
    });
    this.closing = observe_shutdown(
      this.shutdown_settlement,
      { deadline: options.deadline },
      'Shutdown deadline expired; ownership retained: mover',
      ['mover'],
    );
    for (const controller of this.controllers.values()) controller.abort();
    return this.closing;
  }
}

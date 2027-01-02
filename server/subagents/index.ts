import { account_for_start } from '../agent_accounts/index.ts';
/**
 * The sub-agents that Regular Staff starts for an agent. Each one has its own conversation, process
 * and identity, as an agent that reviews has. Its row is a background task in the conversation of
 * the agent that asked, so every screen shows it as the sub-agents of the programs.
 */
import { randomBytes, randomUUID } from 'node:crypto';
import { canonical_principal } from '../agent_identity/data.ts';
import {
  ASKING_MANAGER_ENV,
  SUBAGENT_ID_ENV,
  subagent_key,
  subagent_name,
  subagent_of,
  subagent_of_key,
  asking_conversations,
  subagents,
  subagents_in,
} from '../agent_identity/subagents.ts';
import type { Subagent } from '../agent_identity/subagents.ts';
import type { ConnectionOperations } from '../connections/service.ts';
import { model_name_on } from '../conversation/backend_state.ts';
import {
  ConversationRoleMaterials,
  FLOOR_DEFAULT_ACCESS,
  PromptDeliveryMode,
  PromptDeliveryRefused,
  PromptDeliverySuppressed,
  require_conversation_backend_key,
} from '../conversation/contracts.ts';
import {
  BackgroundTaskEndedEventPayload,
  BackgroundTaskStartedEventPayload,
} from '../conversation/events.ts';
import { model_name } from '../conversation/logic/model_name.ts';
import { text_message_content } from '../conversation/message_content.ts';
import { published_attention } from '../conversation/publication/persistence.ts';
import { read_question } from '../conversation/publication/questions.ts';
import type { SqliteProcessConversationSystem } from '../conversation/system.ts';
import type { ChangeSignal } from '../core/changes/index.ts';
import { PlannerError } from '../core/contracts.ts';
import type { Principal, RequestContext } from '../core/contracts.ts';
import type { Database, ReadSql } from '../core/database/contracts.ts';
import { read_dangerous_mode } from '../dangerous_mode/data.ts';
import { read_presence } from '../executor/home_presence_store.ts';
import { conversation_machine_id } from '../machines/conversation_machine.ts';
import { conversations_with_queues } from '../message_delivery/data/messages.ts';
import { sender_conversation_link_key } from '../message_delivery/service.ts';
import {
  conversation_link_lock,
  new_conversation_id,
  refusal_words,
  start_agent_conversation,
} from '../runtime/conversation_start.ts';
import { SUBAGENT_LABEL } from '../shared/identity.ts';
import type { PendingAsk } from '../shared/navigation.ts';
import { last_turn_error } from '../tickets/turn_reports.ts';
import { access_of_subagent } from './access.ts';
import * as data from './data.ts';
import { SUBAGENT_ROLE_TEXT } from './role_text.ts';

export const MAXIMUM_WORKING = 3;
const MAXIMUM_TITLE_CHARACTERS = 80;
/** The home changes often, and most changes are not about a sub-agent. */
const LOOK_AGAIN_MS = 500;
const LISTED = 10;
const DECIDE_YOURSELF =
  'Nobody answers a question here. Decide yourself, and name your choice in your report.';

type Ending = 'completed' | 'failed' | 'stopped';
type PermissionAsk = Extract<PendingAsk, { kind: 'permission' }>;
type UserInputAsk = Extract<PendingAsk, { kind: 'user_input' }>;
export interface SubagentOrder {
  readonly program: string;
  /** Empty: the default of the program. */
  readonly model: string;
  readonly reasoning_effort: string | null;
  readonly account_id: string;
  readonly title: string;
  readonly task: string;
}
export interface SubagentsRuntime {
  readonly database: Database;
  readonly changes: ChangeSignal;
  readonly core: SqliteProcessConversationSystem;
  readonly cards: Pick<
    ConnectionOperations['cards'],
    | 'record'
    | 'create'
    | 'correct'
    | 'cancel_those_of_subagents'
    | 'subagent_asks'
    | 'settle_deliveries_of_subagents'
  >;
}
interface Asker {
  readonly principal: Principal;
  readonly conversation_id: string;
}
/** As the cards name it. */
const requester_id = ({ asking_conversation_id, subagent_id }: Subagent): string =>
  subagent_of_key(subagent_key(asking_conversation_id, subagent_id)).id;
const refused = (message: string) => new PlannerError('validation', message);

export class Subagents {
  private readonly runtime: SubagentsRuntime;
  /** Their message is on its way, so a turn that ended before it is not their report. */
  private readonly sending = new Map<string, number>();
  /** How often each agent was stopped, so a start that ran beside the stop ends too. */
  private readonly stops = new Map<string, number>();
  /** Their row ends before their program does. */
  private readonly ending = new Set<string>();
  private readonly tasks = new Set<Promise<unknown>>();
  private next_look: NodeJS.Timeout | null = null;
  private stop_looking: (() => void) | undefined;
  private look: () => void = () => {};
  constructor(runtime: SubagentsRuntime) {
    this.runtime = runtime;
    runtime.core.end_subagents = (conversation_id, how) => this.end_all(conversation_id, how);
  }

  // What the agent that asked can do

  async start(ctx: RequestContext, order: SubagentOrder): Promise<Subagent & { name: string }> {
    const asker = this.asker(ctx);
    const title = order.title.trim().replace(/\s+/g, ' ');
    if (!title || title.length > MAXIMUM_TITLE_CHARACTERS)
      throw refused(`A title needs 1 to ${MAXIMUM_TITLE_CHARACTERS} characters.`);
    if (!order.task.trim()) throw refused('A sub-agent needs a task.');
    const program = require_conversation_backend_key(order.program);
    return await this.one_at_a_time(asker, async () => {
      const { database, core } = this.runtime;
      const stops = this.stops.get(asker.conversation_id);
      const machine_id = database.read((sql) => {
        this.require_a_free_place(sql, asker);
        this.require_access(sql, program, asker);
        const machine = conversation_machine_id(sql, asker.conversation_id)!;
        const account = account_for_start(sql, {
          program,
          account_id: order.account_id,
          machine_id: machine,
        });
        if ('refusal' in account) throw refused(account.refusal);
        // Older machine code would start it as the Worker itself.
        if (read_presence(sql, machine)?.lease?.starts_subagents !== true)
          throw refused('This computer must finish its update before it can start a sub-agent.');
        return machine;
      });
      const start = core.options.store.read_conversation(asker.conversation_id)!.resolved_start();
      const subagent: Subagent = {
        subagent_id: `subagent_${randomBytes(4).toString('hex')}`,
        conversation_id: new_conversation_id(),
        asking_conversation_id: asker.conversation_id,
      };
      const { subagent_id, conversation_id } = subagent;
      await start_agent_conversation(
        core,
        database,
        subagent_key(asker.conversation_id, subagent_id),
        {
          backend_key: program,
          account_id: order.account_id,
          model: order.model,
          reasoning_effort: order.reasoning_effort,
          role_materials: new ConversationRoleMaterials({
            role_text: SUBAGENT_ROLE_TEXT,
            identity_environment_variables: [
              ['PLAN_ACTOR', 'subagent'],
              [SUBAGENT_ID_ENV, subagent_id],
              ...(start.role_materials?.identity_environment_variables ?? []).filter(([name]) =>
                name.startsWith('PLAN_TICKET_'),
              ),
              ...(asker.principal.kind === 'manager'
                ? [[ASKING_MANAGER_ENV, asker.principal.id] as const]
                : []),
            ],
          }),
          workspace_folder: start.workspace_folder,
          workspace_path_policy: start.workspace_path_policy,
          access: FLOOR_DEFAULT_ACCESS,
          machine_id,
        },
        { conversation_id },
      );
      const model = core.options.store.read_conversation(conversation_id)!.model;
      const words = database.read((sql) =>
        model_name_on(sql, program, model ?? '', machine_id, order.account_id),
      );
      const name = `${words ?? model_name(program)} · ${title}`;
      await this.begin(subagent, name);
      this.send(subagent, order.task);
      await this.end_after_a_stop(subagent, stops);
      return { ...subagent, name };
    });
  }
  /** It joins the work, or gives a sub-agent that reported more to do. It still knows its work. */
  async message(ctx: RequestContext, subagent_id: string, text: string): Promise<void> {
    const asker = this.asker(ctx);
    if (!text.trim()) throw refused('A message needs text.');
    await this.one_at_a_time(asker, async () => {
      const subagent = this.own(asker, subagent_id);
      const { database, core } = this.runtime;
      const stops = this.stops.get(asker.conversation_id);
      const { backend_key } = core.options.store.read_conversation(subagent.conversation_id)!;
      const { works, name } = database.read((sql) => {
        const works = data.works(sql, subagent);
        if (!works) this.require_a_free_place(sql, asker);
        if (
          conversation_machine_id(sql, subagent.conversation_id) !==
          conversation_machine_id(sql, asker.conversation_id)
        )
          throw refused('It worked on the computer that you had before. Start a new sub-agent.');
        this.require_access(sql, backend_key, asker);
        return { works, name: subagent_name(sql, subagent) };
      });
      if (!works) await this.begin(subagent, name);
      this.send(subagent, text);
      await this.end_after_a_stop(subagent, stops);
    });
  }
  private async end_after_a_stop(subagent: Subagent, stops: number | undefined): Promise<void> {
    if (this.stops.get(subagent.asking_conversation_id) === stops) return;
    await this.end(subagent);
    throw refused('The agent that asked was stopped.');
  }
  async stop_one(ctx: RequestContext, subagent_id: string): Promise<void> {
    const subagent = this.own(this.asker(ctx), subagent_id);
    await this.end(subagent);
  }
  list(ctx: RequestContext): {
    machine_id: string | null;
    subagents: { subagent_id: string; name: string; works: boolean }[];
    older_left_out: number;
  } {
    const { conversation_id } = this.asker(ctx);
    return this.runtime.database.read((sql) => ({
      machine_id: conversation_machine_id(sql, conversation_id),
      ...this.newest(sql, conversation_id),
    }));
  }

  /** Those that work and the last ones that started. */
  private newest(sql: ReadSql, conversation_id: string) {
    const all = subagents(sql, conversation_id);
    const working = new Set(
      data.working(sql, conversation_id).map(({ subagent_id }) => subagent_id),
    );
    const shown = all.filter(
      ({ subagent_id }, at) => working.has(subagent_id) || at >= all.length - LISTED,
    );
    return {
      subagents: shown.map((subagent) => ({
        subagent_id: subagent.subagent_id,
        name: subagent_name(sql, subagent),
        works: working.has(subagent.subagent_id),
      })),
      older_left_out: all.length - shown.length,
    };
  }
  private asker({ principal, conversationId }: RequestContext): Asker {
    if (!['ticket', 'manager', 'chief'].includes(principal.kind) || conversationId === null)
      throw new PlannerError(
        'agent_forbidden',
        'Only a Worker, a Manager or The Boss can have a sub-agent of Regular Staff.',
      );
    return { principal, conversation_id: conversationId };
  }
  private own(asker: Asker, subagent_id: string): Subagent {
    const own = this.runtime.database.read((sql) =>
      subagent_of(sql, asker.conversation_id, subagent_id),
    );
    if (!own) throw new PlannerError('not_found', `You have no sub-agent ${subagent_id}.`);
    return own;
  }
  private require_a_free_place(sql: ReadSql, { conversation_id }: Asker): void {
    if (data.working(sql, conversation_id).length >= MAXIMUM_WORKING)
      throw refused(
        `${MAXIMUM_WORKING} sub-agents work for you now, and that is the limit. Wait for a report, or stop one.`,
      );
  }
  private require_access(sql: ReadSql, program: string, { conversation_id }: Asker): void {
    if (access_of_subagent(sql, program, conversation_id) === null)
      throw refused(
        `You ask the User first, and ${program} cannot do that here. Choose another program.`,
      );
  }
  private one_at_a_time<T>({ conversation_id }: Asker, work: () => Promise<T>): Promise<T> {
    return conversation_link_lock(`subagents:${conversation_id}`).run(work);
  }

  // Its work

  private async begin(subagent: Subagent, name: string): Promise<void> {
    const { core } = this.runtime;
    const { asking_conversation_id, subagent_id } = subagent;
    await core.record_events_transaction(asking_conversation_id, (tx) => {
      core.options.store.record_background_task_started_in_transaction(
        tx,
        asking_conversation_id,
        subagent_id,
        name,
      );
      return {
        value: null,
        payloads: [
          new BackgroundTaskStartedEventPayload({
            task_id: subagent_id,
            task_description: name,
            run_id: randomUUID(),
          }),
        ],
      };
    });
  }
  /** False: it ended before, so nobody has to hear of it again. */
  private async finish(subagent: Subagent, ending: Ending): Promise<boolean> {
    const { core } = this.runtime;
    const { asking_conversation_id, subagent_id } = subagent;
    return await core.record_events_transaction(asking_conversation_id, (tx) => {
      const run_id = data.last_run(tx, subagent);
      const description = core.options.store.record_background_task_ended_in_transaction(
        tx,
        asking_conversation_id,
        subagent_id,
      );
      return description === null
        ? { value: false, payloads: [] }
        : {
            value: true,
            payloads: [
              new BackgroundTaskEndedEventPayload({
                task_id: subagent_id,
                task_description: description,
                task_status: ending,
                ...(run_id === undefined ? {} : { run_id }),
              }),
            ],
          };
    });
  }
  /** The start of a program can take long, and the agent that asked does not wait for it. */
  private send(subagent: Subagent, text: string): void {
    const { core, database } = this.runtime;
    const { conversation_id, subagent_id } = subagent;
    const count = (by: number) =>
      this.sending.set(subagent_id, (this.sending.get(subagent_id) ?? 0) + by);
    count(1);
    this.track(
      (async () => {
        let problem: string | null = null;
        try {
          const fate = await core.send(conversation_id, text_message_content(text), {
            sender_label: 'The agent that asked for you',
            mode: PromptDeliveryMode.steer,
          });
          if (fate instanceof PromptDeliveryRefused)
            problem = refusal_words(database, conversation_id, fate);
          else if (fate instanceof PromptDeliverySuppressed) problem = fate.reason;
        } catch (error) {
          if (core.shutting_down) return;
          console.error('a sub-agent did not get its message', subagent_id, error);
          problem = error instanceof Error ? error.message : String(error);
        } finally {
          count(-1);
          this.look();
        }
        if (problem === null) return;
        if (await core.is_running(conversation_id))
          await this.tell(subagent, randomUUID(), `did not get your message: ${problem}`);
        else await this.report(subagent, 'failed', randomUUID(), `could not start: ${problem}`);
      })(),
    );
  }
  /** Wakes the agent that asked. Its row ends after that, so a stop between the two loses no report. */
  private async report(
    subagent: Subagent,
    ending: Ending,
    identity: string,
    words: string,
  ): Promise<void> {
    if (!this.runtime.database.read((sql) => data.works(sql, subagent))) return;
    await this.tell(subagent, identity, words);
    // After its row ends, no look comes back to its questions.
    await this.cancel_its_questions(subagent);
    await this.finish(subagent, ending);
  }
  private async tell(subagent: Subagent, identity: string, words: string): Promise<void> {
    const { core, database } = this.runtime;
    const { asking_conversation_id: to, subagent_id } = subagent;
    const { asker, name } = database.read((sql) => ({
      asker: canonical_principal(sql, to),
      name: subagent_name(sql, subagent),
    }));
    if (asker === null) return;
    await conversation_link_lock(sender_conversation_link_key(database, asker)).run(() =>
      core.send(to, text_message_content(`Sub-agent “${name}” (${subagent_id}) ${words}`), {
        sender_label: SUBAGENT_LABEL,
        sender_message_id: `${subagent_id}:${identity}`,
        mode: PromptDeliveryMode.steer,
        record_refusal: true,
      }),
    );
  }

  // Its end

  private async end(subagent: Subagent, how: 'kill' | 'leave' = 'kill'): Promise<boolean> {
    const { core } = this.runtime;
    const { conversation_id, subagent_id } = subagent;
    this.ending.add(subagent_id);
    try {
      const [ended] = await Promise.all([
        this.finish(subagent, 'stopped'),
        this.cancel_its_cards(subagent),
        how === 'kill'
          ? core.kill(conversation_id, { reason: 'explicit_kill' })
          : core.leave_removed_machine(conversation_id, { for_good: true }),
      ]);
      return ended;
    } finally {
      this.ending.delete(subagent_id);
    }
  }
  /** A late answer would start it again. */
  private async cancel_its_cards(subagent: Subagent): Promise<void> {
    await this.runtime.cards.cancel_those_of_subagents(
      subagent.asking_conversation_id,
      requester_id(subagent),
    );
  }
  private async end_all(conversation_id: string, how: 'kill' | 'leave'): Promise<void> {
    const { core, database, cards } = this.runtime;
    const all = database.read((sql) => subagents(sql, conversation_id));
    // First, because a sub-agent that starts now has no row yet.
    this.stops.set(conversation_id, (this.stops.get(conversation_id) ?? 0) + 1);
    if (!all.length) return;
    // One without a row, a program and a message has nothing to end.
    const can_work = new Set([
      ...core.conversations_with_a_program(),
      ...database.read((sql) => [
        ...data.working(sql, conversation_id).map((subagent) => subagent.conversation_id),
        ...conversations_with_queues(sql),
      ]),
    ]);
    const to_end = how === 'leave' ? all : all.filter((one) => can_work.has(one.conversation_id));
    const failed = (id: string) => (error: unknown) => {
      if (!core.shutting_down) console.error('a sub-agent did not stop', id, error);
    };
    await this.track(
      Promise.all([
        ...to_end.map((subagent) => this.end(subagent, how).catch(failed(subagent.subagent_id))),
        cards.cancel_those_of_subagents(conversation_id).catch(failed(conversation_id)),
      ]),
    );
  }

  // What nobody calls: reports, questions, and the limits of the agent that asked

  start_looking(): void {
    let running = false;
    let changed = false;
    let stopped = false;
    const look = (): void => {
      if (running) changed = true;
      else if (!stopped) this.next_look ??= setTimeout(() => void run(), LOOK_AGAIN_MS).unref();
    };
    const run = async (): Promise<void> => {
      this.next_look = null;
      running = true;
      changed = false;
      await this.track(this.settle());
      running = false;
      if (changed) look();
    };
    const unsubscribe = this.runtime.changes.subscribe(look);
    this.look = look;
    this.stop_looking = () => {
      stopped = true;
      unsubscribe();
    };
    look();
  }
  stop(): void {
    this.stop_looking?.();
    if (this.next_look) clearTimeout(this.next_look);
  }
  async settled(): Promise<void> {
    while (this.tasks.size) await Promise.allSettled([...this.tasks]);
  }
  private track<T>(work: Promise<T>): Promise<T> {
    this.tasks.add(work);
    void work
      .catch((error: unknown) => {
        if (!this.runtime.core.shutting_down) console.error('a sub-agent failed', error);
      })
      .finally(() => this.tasks.delete(work));
    return work;
  }
  async settle(): Promise<void> {
    const failed = (id: string) => (error: unknown) => {
      if (!this.runtime.core.shutting_down)
        console.error('a sub-agent was not brought up to date', id, error);
    };
    // The report of one waits for its asker, so it does not hold up the others.
    await Promise.all([
      this.runtime.cards.settle_deliveries_of_subagents().catch(failed('its cards')),
      ...this.runtime.database
        .read((sql) => this.to_look_at(sql))
        .map((subagent) => this.settle_one(subagent).catch(failed(subagent.subagent_id))),
    ]);
  }
  /** A home keeps the sub-agents of its Managers for months, so a look leaves out those at rest. */
  private to_look_at(sql: ReadSql): Subagent[] {
    const found = [
      ...data.working(sql),
      ...subagents_in(sql, this.runtime.core.running_conversations()),
      ...asking_conversations(sql)
        .filter((id) => data.state_of_asker(sql, canonical_principal(sql, id)) === 'gone')
        .flatMap((id) => subagents(sql, id)),
    ];
    return [...new Map(found.map((subagent) => [subagent.subagent_id, subagent])).values()];
  }
  private async settle_one(subagent: Subagent): Promise<void> {
    const { core, database } = this.runtime;
    const { asking_conversation_id, conversation_id } = subagent;
    const { asker, ...now } = database.read((sql) => ({
      asker: data.state_of_asker(sql, canonical_principal(sql, asking_conversation_id)),
      works: data.works(sql, subagent),
    }));
    let { works } = now;
    const is_ending = this.ending.has(subagent.subagent_id);
    if (asker === 'gone' || (asker === 'rests' && works)) {
      await this.end(subagent);
      if (asker === 'gone') database.write((tx) => data.forget(tx, conversation_id));
      return;
    }
    const is_running = await core.is_running(conversation_id);
    // The answer to a card can come after the report, and then it works again.
    if (is_running && !works && !is_ending) {
      await this.begin(
        subagent,
        database.read((sql) => subagent_name(sql, subagent)),
      );
      works = true;
    }
    if (is_running && !(await this.keeps_to_the_limits(subagent))) {
      if (await this.end(subagent))
        await this.tell(
          subagent,
          randomUUID(),
          'was stopped, because the access of agents changed and it could not take the change during its work. To go on under the access of now, send it a message.',
        );
      return;
    }
    await this.settle_questions(subagent);
    if (!works || is_running || this.sending.get(subagent.subagent_id)) return;
    if ((await core.held_prompts(conversation_id)).length) return;
    const { turn, waits, said, error, cost } = database.read((sql) => ({
      turn: data.last_turn(sql, conversation_id),
      waits: data.has_background_work(sql, conversation_id),
      said: data.last_words(sql, conversation_id),
      error: last_turn_error(sql, conversation_id),
      cost: data.cost_words(sql, conversation_id),
    }));
    const identity = `turn-${turn?.turn_number ?? 'none'}`;
    const ends = [said, cost].filter(Boolean).join('\n\n');
    switch (turn?.status) {
      case 'intent':
      case 'running':
        return;
      case 'completed':
        if (!waits)
          await this.report(
            subagent,
            'completed',
            identity,
            said === null
              ? 'ended its work without a report. To ask for one, send it a message.'
              : `reports:\n\n${ends}`,
          );
        return;
      case 'interrupted':
        return await this.report(subagent, 'stopped', identity, `was stopped.\n\n${ends}`.trim());
      case 'failed':
        return await this.report(
          subagent,
          'failed',
          identity,
          `failed: ${error}\n\n${ends}`.trim(),
        );
      default:
        return await this.report(
          subagent,
          'failed',
          identity,
          'was lost before it ended its work, for example in a restart. To go on, send it a message.',
        );
    }
  }
  /** False: it works with more than the agent that asked can have now. */
  private async keeps_to_the_limits(subagent: Subagent): Promise<boolean> {
    const { core, database } = this.runtime;
    const { asking_conversation_id, conversation_id } = subagent;
    const { backend_key } = core.options.store.read_conversation(conversation_id)!;
    const access = database.read((sql) =>
      access_of_subagent(sql, backend_key, asking_conversation_id),
    );
    if (access === null) return false;
    return (await core.takes_current_access(conversation_id)) || access.free;
  }

  // Its questions

  private async settle_questions(subagent: Subagent): Promise<void> {
    const { core, database, cards } = this.runtime;
    const { asking_conversation_id, conversation_id } = subagent;
    const { open, asked, dangerous } = database.read((sql) => ({
      open: (
        published_attention(sql, [conversation_id]).get(conversation_id)?.open_questions ?? []
      ).map((question) => ({
        sequence: question.sequence,
        ask: read_question(sql, conversation_id, question),
      })),
      asked: cards.subagent_asks(sql, asking_conversation_id, requester_id(subagent)),
      dangerous: read_dangerous_mode(sql).enabled,
    }));
    for (const { body } of asked)
      if (
        body.state === 'pending' &&
        !open.some(({ sequence }) => sequence === body.card.asked_sequence)
      )
        await cards.correct(body.card_id, () => ({
          state: dangerous ? 'allowed_by_dangerous_mode' : 'canceled',
        }));
    for (const { sequence, ask } of open) {
      if (ask.kind === 'user_input') {
        await this.answer_alone(conversation_id, ask);
        continue;
      }
      // The agent that asked speaks with the User, so a sub-agent has no request for a key.
      if (ask.kind !== 'permission') continue;
      const card = asked.find(({ body }) => body.card.asked_sequence === sequence)?.body;
      if (card === undefined) await this.ask_in_the_chat(subagent, sequence, ask);
      else if (card.state !== 'pending') {
        const option = ask.options.find(({ option_kind }) =>
          card.state === 'allowed_once'
            ? option_kind === 'allow_once'
            : option_kind.startsWith('reject'),
        );
        if (option)
          await core.answer_permission_ask(
            conversation_id,
            ask.ask_id,
            option.option_id,
            `subagent-ask:${card.card_id}`,
          );
      }
    }
  }
  private async cancel_its_questions(subagent: Subagent): Promise<void> {
    const { database, cards } = this.runtime;
    const asked = database.read((sql) =>
      cards.subagent_asks(sql, subagent.asking_conversation_id, requester_id(subagent)),
    );
    for (const { body } of asked)
      if (body.state === 'pending')
        await cards.correct(body.card_id, () => ({ state: 'canceled' }));
  }
  private async ask_in_the_chat(
    { asking_conversation_id, conversation_id }: Subagent,
    asked_sequence: number,
    { title, detail, reason }: PermissionAsk,
  ): Promise<void> {
    const { cards } = this.runtime;
    await cards.record(asking_conversation_id, (tx) => {
      const principal = canonical_principal(tx, conversation_id);
      if (principal === null) return { value: null, payloads: [] };
      return cards.create(
        tx,
        {
          ctx: { principal, conversationId: conversation_id },
          conversation: asking_conversation_id,
          account_id: null,
          card: { type: 'subagent_ask', asked_sequence, title, detail, reason: reason ?? null },
        },
        'pending',
      );
    });
  }
  /** The sub-agents of the programs cannot ask the User what to do either. */
  private async answer_alone(
    conversation_id: string,
    { request_id, questions }: UserInputAsk,
  ): Promise<void> {
    const { core } = this.runtime;
    const operation = `subagent-question:${request_id}`;
    if (questions.every(({ allow_other }) => allow_other))
      await core.answer_user_input(
        conversation_id,
        request_id,
        questions.map(({ question_id }) => ({ question_id, answers: [DECIDE_YOURSELF] })),
        operation,
      );
    else await core.decline_user_input(conversation_id, request_id, operation);
  }
}

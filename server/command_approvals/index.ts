/** Asks the User for each command that waits: one card, where the person looks for it. */
import { has_full_access } from '../agent_access/index.ts';
import { read_dangerous_mode } from '../dangerous_mode/data.ts';
import type { ConnectionOperations } from '../connections/service.ts';
import { encoded } from '../request_cards/delivery.ts';
import type { ChangeSignal } from '../core/changes/index.ts';
import type { Principal, RequestContext } from '../core/contracts.ts';
import type { Database, ReadSql } from '../core/database/contracts.ts';
import { CHIEF } from '../core/contracts.ts';
import { current_conversation } from '../request_cards/origin.ts';
import type { ConnectionCard, ConnectionCardRowBody } from '../shared/conversationView.ts';
import { read_ticket } from '../tickets/data/index.ts';
import { find_definition } from '../worker_types/store.ts';
import type { CommandText, WaitingCommand } from './contracts.ts';
import * as data from './data.ts';

/** The home changes often, and most changes add no command. */
const LOOK_AGAIN_MS = 500;
/** After this, the card comes without the accounts, and the first test of the script asks for them. */
const READ_TOOLS_MS = 2_000;

type CommandCard = Extract<ConnectionCard, { type: 'command' }>;
interface Question {
  /** The agent whose chat shows the card. */
  readonly ctx: RequestContext & { readonly conversationId: string };
  readonly card: CommandCard;
}
interface Ended {
  readonly command: WaitingCommand;
  readonly state: 'full_access' | 'allowed_before' | 'gone';
}
type NamedAccount = Awaited<
  ReturnType<ConnectionOperations['permissions']['named_in_script']>
>[number];
/** What a script names. Null if this is not known now. */
type Named = readonly NamedAccount[] | null;
export interface CommandApprovalsRuntime {
  readonly database: Database;
  readonly changes: ChangeSignal;
  readonly connections: {
    readonly cards: Pick<
      ConnectionOperations['cards'],
      'record' | 'create' | 'waiting' | 'correct'
    >;
    readonly accounts: Pick<ConnectionOperations['accounts'], 'named_in'>;
    readonly permissions: Pick<
      ConnectionOperations['permissions'],
      'named_in_script' | 'accounts_to_ask'
    >;
  };
  now(): number;
}

export class CommandApprovals {
  private readonly runtime: CommandApprovalsRuntime;
  private next_look: NodeJS.Timeout | null = null;
  private stop_looking: (() => void) | undefined;
  /** The scripts whose tools a service did not give yet. */
  private readonly unanswered = new Set<string>();
  /** The last answer about each script that waits, for a look that a slow service leaves without. */
  private readonly last_named = new Map<string, readonly NamedAccount[]>();
  private look_again: (() => void) | undefined;
  constructor(runtime: CommandApprovalsRuntime) {
    this.runtime = runtime;
  }
  start(): void {
    let running = false;
    let changed = false;
    let stopped = false;
    const look = (): void => {
      // An older look that ends last would undo a newer one.
      if (running) changed = true;
      else if (!stopped) this.next_look ??= setTimeout(() => void run(), LOOK_AGAIN_MS).unref();
    };
    const run = async (): Promise<void> => {
      this.next_look = null;
      running = true;
      changed = false;
      try {
        await this.settle();
      } catch (error) {
        console.error('The question for a command was not brought up to date', error);
      }
      running = false;
      if (changed) look();
    };
    const unsubscribe = this.runtime.changes.subscribe(look);
    this.look_again = look;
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
  /** The card that waits for this Ticket, so that its page can answer it too. */
  waiting_card(sql: ReadSql, ticket_id: string): ConnectionCardRowBody | null {
    const ticket = read_ticket(sql, ticket_id);
    const owners = data.ticket_owners(ticket);
    const commands = data.workflow_commands(ticket.workflow.stages);
    const approvals = data
      .waiting_commands(sql)
      .filter(
        ({ kind, owner_id, sha256 }) =>
          owners.some((owner) => owner.kind === kind && owner.owner_id === owner_id) &&
          commands.some((command) => command.sha256 === sha256),
      )
      .map(({ approval_id }) => approval_id);
    const waiting = this.runtime.connections.cards.waiting(sql, 'command');
    return waiting.find(({ body }) => approvals.includes(body.card.approval_id))?.body ?? null;
  }
  /** Each waiting command has one card in the right chat, and no other card waits. */
  async settle(): Promise<void> {
    this.settle_commands();
    const waiting = this.runtime.database.read(data.waiting_commands);
    const scripts = waiting.filter(({ kind }) => kind === 'watch_script');
    // A service can be slow, so only the card of its own script waits for it.
    await this.correct_cards(({ approval_id }) =>
      scripts.every((script) => script.approval_id !== approval_id),
    );
    for (const command of waiting)
      if (!scripts.includes(command))
        await one_card(command, () => this.ask(command.approval_id, null));
    for (const approval_id of this.last_named.keys())
      if (scripts.every((script) => script.approval_id !== approval_id))
        this.last_named.delete(approval_id);
    await Promise.all(
      scripts.map((script) =>
        one_card(script, async () => {
          const named = await this.named_accounts(script);
          await this.correct_cards(({ approval_id }) => approval_id === script.approval_id, named);
          await this.end_earlier_cards(script, named);
          await this.ask(script.approval_id, named);
        }),
      ),
    );
  }
  private async correct_cards(
    applies: (card: CommandCard) => boolean,
    named: Named = null,
  ): Promise<void> {
    const { database, connections } = this.runtime;
    const { cards } = connections;
    for (const { conversation_id, body } of database.read((sql) => cards.waiting(sql, 'command'))) {
      if (!applies(body.card)) continue;
      const correction = (sql: ReadSql) => this.correction(sql, conversation_id, body.card, named);
      await one_card(body.card, async () => {
        if (database.read(correction) !== null) await cards.correct(body.card_id, correction);
      });
    }
  }
  /** An earlier text of the script can still ask for the same account. */
  private async end_earlier_cards(script: WaitingCommand, named: Named): Promise<void> {
    const { database, connections } = this.runtime;
    const { cards } = connections;
    for (const { body } of database.read((sql) => cards.waiting(sql, 'script'))) {
      if (body.card.script_id !== script.owner_id) continue;
      const replaced = (sql: ReadSql) =>
        this.question(sql, script.approval_id, named)?.card.accounts.some(
          ({ account_id }) => account_id === body.card.account_id,
        )
          ? { state: 'canceled' as const }
          : null;
      if (database.read(replaced) !== null) await cards.correct(body.card_id, replaced);
    }
  }
  private async ask(approval_id: string, named: Named): Promise<void> {
    const { database, connections } = this.runtime;
    const { cards } = connections;
    const question = database.read((sql) => this.missing_question(sql, approval_id, named));
    if (question === null) return;
    const conversation = question.ctx.conversationId;
    await cards.record(conversation, (tx) => {
      const now_missing = this.missing_question(tx, approval_id, named);
      if (now_missing === null || now_missing.ctx.conversationId !== conversation)
        return { value: null, payloads: [] };
      const { ctx, card } = now_missing;
      return cards.create(tx, { ctx, conversation, account_id: null, card }, 'pending');
    });
  }
  private async named_accounts(script: WaitingCommand): Promise<Named> {
    const { database, connections } = this.runtime;
    const { approval_id } = script;
    const text = database.read((sql) => this.find(sql, script))?.command.text;
    if (text === undefined) return null;
    const last = () => this.last_named.get(approval_id) ?? null;
    if (this.unanswered.has(approval_id)) return last();
    let limit: NodeJS.Timeout | undefined;
    let is_late = false;
    const accounts = connections.accounts.named_in(text).map(({ account_id }) => account_id);
    this.unanswered.add(approval_id);
    const named = connections.permissions
      .named_in_script(accounts, text)
      .then((found) => {
        const changed = encoded(found) !== encoded(last());
        this.last_named.set(approval_id, found);
        if (is_late && changed) this.look_again?.();
        return found;
      })
      .catch((error: unknown) => {
        console.warn('the services of a script could not be read', script.owner_id, String(error));
        return last();
      })
      .finally(() => {
        clearTimeout(limit);
        this.unanswered.delete(approval_id);
      });
    return await Promise.race([
      named,
      new Promise<Named>((resolve) => {
        limit = setTimeout(() => {
          is_late = true;
          resolve(last());
        }, READ_TOOLS_MS);
      }),
    ]);
  }
  /** Ends the wait for a program that has full access now, for a command that the User allowed in
   * another Ticket, and for a command that is gone. */
  private settle_commands(): void {
    const { database, now } = this.runtime;
    const ends = (sql: ReadSql) =>
      data.waiting_commands(sql).flatMap((command): Ended[] => {
        if (has_full_access(sql, command.program)) return [{ command, state: 'full_access' }];
        if (data.user_allowed_before(sql, command, command.author, command.sha256))
          return [{ command, state: 'allowed_before' }];
        return this.find(sql, command) === null ? [{ command, state: 'gone' }] : [];
      });
    if (!database.read(ends).length) return;
    database.write((tx) => {
      for (const { command, state } of ends(tx))
        if (state === 'gone') data.forget_waiting(tx, command.approval_id);
        else
          data.settle_command(tx, command.approval_id, 'allowed', {
            by_user: state === 'allowed_before',
            now: now(),
          });
    });
  }
  /** Null: the card is still right. */
  private correction(sql: ReadSql, conversation_id: string, card: CommandCard, named: Named) {
    const { state, answered_by_user } = data.approval_state(sql, card.approval_id) ?? {};
    if (state === 'allowed')
      return {
        state: answered_by_user ? ('allowed_once' as const) : ('allowed_by_full_access' as const),
      };
    if (state === 'waiting' && read_dangerous_mode(sql).enabled)
      return { state: 'allowed_by_dangerous_mode' as const };
    const question = state === 'waiting' ? this.question(sql, card.approval_id, named) : null;
    if (question?.ctx.conversationId !== conversation_id) return { state: 'canceled' as const };
    // Other accounts get a new card, so a press on an old screen allows only what it showed.
    return named !== null && encoded(question.card.accounts) !== encoded(card.accounts)
      ? { state: 'canceled' as const }
      : null;
  }
  private missing_question(sql: ReadSql, approval_id: string, named: Named): Question | null {
    const shown = this.runtime.connections.cards.waiting(sql, 'command');
    return shown.some(({ body }) => body.card.approval_id === approval_id)
      ? null
      : this.question(sql, approval_id, named);
  }
  private question(sql: ReadSql, approval_id: string, named: Named): Question | null {
    if (read_dangerous_mode(sql).enabled) return null;
    const waiting = data.waiting_commands(sql).find((row) => row.approval_id === approval_id);
    const found = waiting ? this.find(sql, waiting) : null;
    if (!waiting || !found) return null;
    const { command, agents, place } = found;
    const { owner_id: script_id, sha256 } = waiting;
    const accounts = this.runtime.connections.permissions.accounts_to_ask(
      sql,
      { script_id, name: command.name, sha256 },
      named ?? [],
    );
    for (const principal of agents) {
      const conversationId = principal && chat_of(sql, principal);
      if (!conversationId) continue;
      const in_its_ticket =
        waiting.kind === 'ticket_command' &&
        principal.kind === 'ticket' &&
        principal.id === waiting.owner_id;
      return {
        ctx: { principal, conversationId },
        card: {
          type: 'command',
          approval_id,
          runs:
            waiting.kind === 'watch_script' || waiting.kind === 'chart_script'
              ? waiting.kind
              : 'command',
          name: command.name,
          text: command.text,
          secret_names: [...command.secret_names],
          place: in_its_ticket ? null : place,
          counts_later: data.counts_later(waiting.kind, waiting.author),
          accounts,
        },
      };
    }
    return null;
  }
  /** The command as it is saved now, and the agents whose chats can show it. The first chat counts. */
  private find(
    sql: ReadSql,
    { kind, owner_id, sha256, author }: WaitingCommand,
  ): { command: CommandText; agents: (Principal | null)[]; place: string | null } | null {
    const one_of = (commands: CommandText[]) => commands.find((c) => c.sha256 === sha256) ?? null;
    if (kind === 'ticket_command') {
      if (!sql.get('SELECT 1 FROM tickets WHERE id=?', [owner_id])) return null;
      const ticket = read_ticket(sql, owner_id);
      const command = one_of(data.workflow_commands(ticket.workflow.stages));
      const supervisor: Principal =
        ticket.manager_id === CHIEF.id ? CHIEF : { kind: 'manager', id: ticket.manager_id };
      return command === null || ticket.stage === 'done'
        ? null
        : {
            command,
            agents: [{ kind: 'ticket', id: owner_id }, author, supervisor, CHIEF],
            place: `For the Ticket “${ticket.title}”.`,
          };
    }
    if (kind === 'worker_type_command') {
      const type = find_definition(sql, owner_id);
      const command = type && one_of(data.workflow_commands(type.stages));
      return (
        command && {
          command,
          agents: [author, CHIEF],
          place: `For each new Ticket of the type “${type.label}”.`,
        }
      );
    }
    if (kind === 'watch_script') {
      const row = sql.get<{
        name: string;
        text: string;
        tested_text: string | null;
        actor_kind: Principal['kind'];
        actor_id: string;
      }>('SELECT name,text,tested_text,actor_kind,actor_id FROM watch_scripts WHERE id=?', [
        owner_id,
      ]);
      const command =
        row &&
        one_of(
          [row.text, row.tested_text].flatMap((text) =>
            text === null ? [] : [data.script_command(row.name, text)],
          ),
        );
      return command
        ? { command, agents: [{ kind: row.actor_kind, id: row.actor_id }], place: null }
        : null;
    }
    const source = sql.get<{
      name: string;
      active_script: string | null;
      kind: Principal['kind'];
      id: string;
    }>(
      `SELECT name,active_script,responsible_kind AS kind,
        COALESCE(responsible_manager_id,responsible_ticket_id,'${CHIEF.id}') AS id FROM measure_sources WHERE id=?`,
      [owner_id],
    );
    const command = source?.active_script
      ? one_of([data.script_command(source.name, source.active_script)])
      : null;
    return (
      command && { command, agents: [author, { kind: source!.kind, id: source!.id }], place: null }
    );
  }
}
/** A card that fails does not hold up the others. */
async function one_card(
  { approval_id }: { readonly approval_id: string },
  work: () => Promise<void>,
): Promise<void> {
  try {
    await work();
  } catch (error) {
    console.error('The question for a command was not brought up to date', approval_id, error);
  }
}
/** Nobody looks for a question in the chat of a Ticket that is done. */
function chat_of(sql: ReadSql, agent: Principal): string | null {
  const exists = { ticket: "tickets WHERE stage!='done' AND id=?", manager: 'managers WHERE id=?' };
  if (agent.kind === 'ticket' || agent.kind === 'manager')
    if (!sql.get(`SELECT 1 FROM ${exists[agent.kind]}`, [agent.id])) return null;
  return current_conversation(sql, agent);
}

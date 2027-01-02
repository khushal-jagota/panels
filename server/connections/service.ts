import { outlook_changes } from './connector/outlook_calendar.ts';
import { IMessages, mac_tools } from './imessage/index.ts';
import type { Macs } from '../executor/imessage/channel.ts';
import {
  IMESSAGE,
  message_service,
  PERSONAL_WHATSAPP,
  WRITE_ANSWER,
} from '../shared/message_replies.ts';
import { message_tools } from './messages/tools.ts';
import { Messages } from './messages/index.ts';
import type { OpenDevice } from './messages/index.ts';
import { open_whatsapp } from './messages/thread.ts';
import { ToolSearch } from './search/index.ts';
import { PlannerError } from '../core/contracts.ts';
import type { RequestContext } from '../core/contracts.ts';
import type { StopOptions } from '../lifecycle/contracts.ts';
import type { RequestCardRuntime } from '../request_cards/service.ts';
import type { ConnectionAccount, ConnectionTool } from '../shared/connections.ts';
import { act, action_result } from './act.ts';
import { Accounts } from './accounts/index.ts';
import type { AccountsRuntime } from './accounts/index.ts';
import { list_accounts, save_renewed_login, type AccountRow } from './accounts/data.ts';
import type { MadeFor } from './accounts/logic/made_for.ts';
import { Logins } from './accounts/logins.ts';
import { connector_ways } from './accounts/ways/connector.ts';
import { program_ways } from './accounts/ways/program.ts';
import type { WaysToSignIn } from './accounts/ways/contracts.ts';
import { ConnectionCards } from './cards/index.ts';
import { ConnectionCopies } from './copies.ts';
import type { ReplicaSource } from './replica/home.ts';
import { tool_label } from './cards/logic/card_words.ts';
import type { ConnectorOutcome, ConnectorTool } from './connector/client.ts';
import type { Connector } from './connector/process.ts';
import { failed, SIGNED_OUT } from './contracts.ts';
import type {
  ActionAnswer,
  ActionRequest,
  ActionResult,
  Acted,
  AgentActionWatcher,
  AskedTool,
  Caller,
  ProgramAction,
  ProgramAnswer,
  ServiceProgram,
} from './contracts.ts';
import { ServiceFiles } from './files/index.ts';
import { Permissions } from './permissions/index.ts';
import type { Permit } from './permissions/index.ts';

export interface ConnectionRuntime
  extends
    RequestCardRuntime,
    Pick<AccountsRuntime, 'client' | 'service' | 'renewable_logins' | 'seal' | 'unseal' | 'now'> {
  readonly macs?: Macs;
  readonly open_device?: OpenDevice;
  availabilityChanged?(): void;
  readonly connector: Connector;
  readonly vault: ReplicaSource['vault'];
  /** Where the connector keeps its files. */
  readonly directory: string;
  /** Removes each file that held a key before, when no backup needs it. */
  remove_old_key_files(): void;
  readonly programs: Readonly<Record<string, ServiceProgram>>;
  /** The time of a restore whose work is not done. */
  unsettled_restore(): number | null;
  restore_is_settled(): void;
}

/**
 * Connected services. An agent or a script calls `run`, and the connector acts. A program of ours
 * calls `use` and acts itself. Nothing else gives a login out.
 */
export class ConnectionOperations {
  /** The choices and answers of a person. Only `run` and `use` ask the question. */
  readonly permissions: Omit<Permissions, 'ask' | 'for_regular_staff' | 'made_for' | 'redeem'>;
  readonly accounts: Accounts;
  readonly discovery = new ToolSearch();
  readonly cards: ConnectionCards;
  readonly files: ServiceFiles;
  readonly copies: ConnectionCopies;
  readonly imessage: IMessages;
  private readonly messages: Messages;
  private readonly rule: Permissions;
  private readonly logins: Logins;
  private readonly runtime: ConnectionRuntime;
  private readonly home_only: AccountsRuntime['home_only'];
  /** Set once, after the start, because the watcher itself reads through this class. */
  agent_actions: AgentActionWatcher | null = null;
  private checking: Promise<void> | null = null;
  private timer: NodeJS.Timeout | null = null;

  constructor(runtime: ConnectionRuntime) {
    this.runtime = runtime;
    this.cards = new ConnectionCards(runtime);
    this.files = new ServiceFiles(runtime);
    this.messages = new Messages(runtime, runtime.open_device ?? open_whatsapp, this.files);
    this.permissions = this.rule = new Permissions({
      database: runtime.database,
      cards: this.cards,
      now: runtime.now,
      perform: async (permit, by_program, asker) => {
        const connectorLinks = !message_service(this.accounts.read(permit.account_id).service);
        return await this.files.hand_over(
          asker.principal,
          await (by_program
            ? this.send_by_program(permit, asker)
            : this.perform_for_agent(permit, asker, asker)),
          connectorLinks,
        );
      },
      ask_for_sign_in: async (asker, account_id) => await this.ask_again(asker, account_id),
      tools: async (account_id, names) => await this.tools_named(account_id, names),
    });
    const { client, now, programs } = runtime;
    const home_only = (this.home_only = (service) =>
      Object.hasOwn(programs, service) ? programs[service]?.for_the_home_only : undefined);
    const describe = (service: string): ReturnType<AccountsRuntime['service']> => {
      const own = home_only(service);
      return own
        ? { name: own.service_name, mcp_address: null, google: false }
        : runtime.service(service);
    };
    const shared = {
      ...{ ...runtime, service: describe, home_only },
      ...{ cards: this.cards, permissions: this.rule },
    };
    const ways = (service: string): WaysToSignIn => by_service.get(service) ?? of_connector;
    const logins = (this.logins = new Logins({ ...shared, ways }));
    const for_ways = { client, now, permissions: this.rule, logins };
    const of_connector = connector_ways(for_ways);
    const by_service = new Map(
      Object.entries(programs).map(([service, program]) => [
        service,
        program_ways(for_ways, program),
      ]),
    );
    this.imessage = new IMessages({
      macs: runtime.macs,
      files: this.files,
      unseal: runtime.unseal,
      rows: () =>
        runtime.database.read(list_accounts).filter(({ service }) => service === IMESSAGE),
      save_login: (row, login) => {
        const sealed = runtime.seal(login);
        runtime.database.write((tx) => save_renewed_login(tx, row, sealed, runtime.now()));
      },
      now: runtime.now,
      changed: () => runtime.availabilityChanged?.(),
    });
    by_service.set(IMESSAGE, this.imessage);
    by_service.set(PERSONAL_WHATSAPP, this.messages);
    this.accounts = new Accounts({ ...shared, logins, ways });
    this.copies = new ConnectionCopies({ ...shared, accounts: this.accounts });
  }

  /** Null: any agent can see this service. */
  only_for_the_home(service: string | null): string | null {
    return service !== null && this.home_only(service) ? service : null;
  }

  /** The inputs of all tools together are large, so only one named tool brings its input. */
  async tools(
    named: string,
    only: string | null = null,
  ): Promise<{ account: ConnectionAccount; tools: ConnectionTool[] }> {
    const row = this.accounts.find(named);
    const tools = only ? [await this.find_tool(row, only)] : await this.all_tools(row);
    return {
      account: this.accounts.show(row.account_id),
      tools: this.permissions.show(row.account_id, tools).map(({ input_schema, ...tool }) => ({
        ...tool,
        label: tool_label(row.service, tool.tool),
        ...(only ? { input_schema } : {}),
      })),
    };
  }
  private program(row: AccountRow): ServiceProgram | undefined {
    return Object.hasOwn(this.runtime.programs, row.service)
      ? this.runtime.programs[row.service]
      : undefined;
  }
  private async all_tools(row: AccountRow): Promise<ConnectorTool[]> {
    if (row.service === IMESSAGE) return mac_tools;
    if (message_service(row.service)) return message_tools;
    const listed = await this.runtime.client.tools(row.connector_service, row.mcp_address !== null);
    if (row.service === 'outlook_calendar') return [...listed, ...outlook_changes];
    return [...listed, ...(this.program(row)?.tools ?? [])];
  }
  /** Git works also when the connector does not, so its own lines need no list of the connector. */
  private async tools_named(account_id: string, names: readonly string[]): Promise<AskedTool[]> {
    const row = this.accounts.read(account_id);
    const own = this.program(row)?.tools ?? [];
    const of = (tools: readonly ConnectorTool[]): AskedTool[] =>
      tools
        .filter(({ tool }) => names.includes(tool))
        .map(({ tool, description, effect }) => ({ tool, description, effect }));
    const found = of(own);
    return found.length === new Set(names).size ? found : of(await this.all_tools(row));
  }
  private async find_tool(row: AccountRow, name: string): Promise<ConnectorTool> {
    const tool = (await this.all_tools(row)).find((candidate) => candidate.tool === name);
    if (!tool)
      throw new PlannerError(
        'not_found',
        `${row.service_name} has no tool ${name}. See \`staff service tools ${row.service}\`.`,
      );
    return tool;
  }

  /** Only reading can happen two times without harm. False also if nothing says what the call does. */
  async only_reads({
    account,
    tool,
    input,
  }: Readonly<Pick<ActionRequest, 'account' | 'tool' | 'input'>>): Promise<boolean> {
    if (tool === null)
      return (
        /^(GET|HEAD)$/i.test(String(input.method)) &&
        // Some services take another method from a header.
        !Object.keys(input.headers ?? {}).some((name) => /override/i.test(name))
      );
    try {
      return (await this.find_tool(this.accounts.find(account), tool)).effect === 'read';
    } catch {
      return false;
    }
  }
  /**
   * Asks the permissions, acts, and gives the result, the refusal of the service or the card. With
   * `made_for`, it acts only for the login that an earlier decision was made for.
   */
  async run(ctx: Caller, request: ActionRequest, made_for?: MadeFor): Promise<ActionAnswer> {
    const row = this.accounts.find(request.account);
    const tool = request.tool === null ? null : await this.find_tool(row, request.tool);
    if ('principal' in ctx && tool && outlook_changes.includes(tool))
      throw new PlannerError('validation', 'Use Calendar to manage Outlook calendars.');
    const messaging = message_service(row.service);
    if (messaging && !tool && 'principal' in ctx)
      throw new PlannerError('validation', 'Choose a listed message tool.');
    const program = this.program(row);
    if (tool && program?.tools.some((own) => own.tool === tool.tool))
      throw new PlannerError('validation', program.use_instead);
    return await this.cards.shield_operation(async () => {
      const answer = await this.rule.ask({
        ctx,
        account_id: row.account_id,
        actions: tool ? [tool.tool] : 'request',
        input:
          messaging && tool?.tool === WRITE_ANSWER
            ? await (row.service === IMESSAGE ? this.imessage : this.messages).draft(
                row,
                request.input,
                'principal' in ctx ? ctx.principal : undefined,
              )
            : !messaging && 'principal' in ctx
              ? this.files.name_files(ctx.principal, request.input)
              : request.input,
        script: request.script,
        only_reads: request.only_reads,
        made_for,
      });
      if (answer.state === 'waiting') return answer;
      if (answer.state === 'blocked') {
        if (answer.signed_out) return failed(SIGNED_OUT, answer.reason);
        throw new PlannerError('agent_forbidden', answer.reason);
      }
      if (!('principal' in ctx))
        return await this.perform(answer.permit, null, undefined, ctx.built_in === 'calendar');
      const result = await this.perform_for_agent(answer.permit, ctx);
      return await this.files.hand_over(ctx.principal, result, !messaging);
    });
  }
  /**
   * Asks the permissions, gives the login to `act` for this one action, and judges a refused login.
   * Null is Regular Staff in its own work, such as a checkout. It only reads, needs no approval, and
   * no person can turn it off. A script of Regular Staff that can do more names itself.
   */
  async use<T>(
    caller: Caller | null,
    action: ProgramAction,
    act: (login: string) => Promise<Acted<T>>,
  ): Promise<ProgramAnswer<T>> {
    const { account_id, tools, unclear, input, after_allow, sign_in_reason } = action;
    const { service, service_name } = this.accounts.read(account_id);
    if (caller !== null && 'principal' in caller && this.home_only(service))
      throw new PlannerError('agent_forbidden', `Only Regular Staff itself uses ${service_name}.`);
    await this.checked(account_id);
    // A lease of the cards still saves in a pause, and no new work can start there.
    const { write_admission } = this.runtime.core;
    if (!write_admission.admits('write')) throw write_admission.refusal();
    // The write permit ends with the question. A push can last longer than an update can wait.
    const opened = await this.cards.shield_operation(async () => {
      const answer =
        caller === null
          ? {
              state: 'run' as const,
              permit: await this.rule.for_regular_staff(account_id, tools, input),
            }
          : await this.rule.ask({
              ctx: caller,
              ...{ account_id, actions: tools, unclear, input, after_allow },
            });
      return answer.state === 'run'
        ? { state: 'run' as const, ...this.logins.open_own(answer.permit) }
        : answer;
    });
    if (opened.state !== 'run') return opened;
    const asker = caller !== null && 'principal' in caller ? caller : null;
    const acted = await act(opened.login);
    // The service did nothing with a login that it refused, so the same request can go again.
    const next = acted.signed_in ? null : await this.logins.next(opened.row);
    return next
      ? await this.judged(asker, next.row, sign_in_reason, await act(next.login))
      : await this.judged(asker, opened.row, sign_in_reason, acted);
  }
  /** The caller gets the answer of the service, except when it came from a dead login. */
  private async judged<T>(
    caller: RequestContext | null,
    row: AccountRow,
    reason: string,
    acted: Acted<T>,
  ): Promise<Extract<ProgramAnswer<T>, { state: 'done' | 'signed_out' }>> {
    if (acted.signed_in) return { state: 'done', value: acted.value };
    if (!(await this.logins.refused(row))) return { state: 'done', value: await acted.pass_on() };
    const message = await this.ask_for_sign_in(caller, row.service, reason, row.account_id);
    return { state: 'signed_out', message };
  }
  /** Gives the words for the agent. */
  async ask_for_sign_in(
    ctx: RequestContext | null,
    service: string,
    reason: string,
    account_id: string | null,
  ): Promise<string> {
    const name = this.home_only(service)?.service_name ?? this.runtime.service(service).name;
    const alone = `${name} is signed out. The User must sign in to it.`;
    if (ctx?.conversationId == null) return alone;
    try {
      const asked = await this.accounts.request_sign_in(ctx, service, reason, account_id);
      return asked.state === 'connected'
        ? `The User signed in to ${name} again. Do this again.`
        : `${name} is signed out, and the User has the request in the chat. You get a message after the sign-in. Then do this again.`;
    } catch (error) {
      console.warn('a sign-in could not be asked for', service, String(error));
      return alone;
    }
  }
  /** For an action that the User allowed when the login was already dead. */
  private async ask_again(asker: RequestContext, account_id: string): Promise<string> {
    const { service } = this.accounts.read(account_id);
    return await this.ask_for_sign_in(asker, service, 'To do what you allowed', account_id);
  }
  /**
   * After a restore, an account waits until the check asked its service. The check itself never
   * comes here: it opens each login with a permit of its own.
   */
  private async checked(account_id: string): Promise<void> {
    if (this.accounts.read(account_id).checked_at === null) await this.checking;
  }
  private async perform_for_agent(
    permit: Permit,
    agent: RequestContext,
    late: RequestContext | null = null,
  ): Promise<ActionResult> {
    const { account_id, actions, input } = permit;
    const act = async () => await this.perform(permit, late, agent.principal);
    const watcher = this.agent_actions;
    if (!watcher?.watches(this.accounts.read(account_id).service)) return await act();
    const tool = actions === 'request' ? null : actions[0]!;
    if (await this.only_reads({ account: account_id, tool, input })) return await act();
    return await watcher.around({ account_id, input, agent }, act);
  }
  /** Only here does an action go to the connector, and only the action of the permit. */
  private async perform(
    permit: Permit,
    late: RequestContext | null = null,
    owner = late?.principal,
    home_calendar = false,
  ): Promise<ActionResult> {
    const { client } = this.runtime;
    const { actions, input } = permit;
    if (actions !== 'request' && actions.length !== 1)
      throw new Error('The connector does one action at a time.');
    await this.checked(permit.account_id);
    const row = this.logins.open(permit);
    const name = actions === 'request' ? null : actions[0]!;
    if (row.service === IMESSAGE) return this.imessage.perform(row, name, input, owner);
    if (message_service(row.service)) return await this.messages.perform(row, name, input, owner);
    const { result, outcome } = await act(
      client,
      row,
      row.connector_id!,
      name,
      name === null ? input : this.files.without_shown_name(input),
      () => this.only_reads({ account: row.account_id, tool: name, input }),
      home_calendar,
    );
    if (!outcome) return result;
    // The service already answered, so a fault here must not hide that.
    const signed_out = await this.logins.heard(row, outcome).catch((error: unknown) => {
      console.error('a connection answer was not used', String(error));
      return false;
    });
    return signed_out && late
      ? failed(SIGNED_OUT, await this.ask_again(late, row.account_id))
      : result;
  }
  private async send_by_program(permit: Permit, asker: RequestContext): Promise<ActionResult> {
    await this.checked(permit.account_id);
    const { row, login } = this.logins.open_own(permit);
    const acted = await this.program(row)!.send(login, permit.input);
    const answer = await this.judged(asker, row, 'To do what you allowed', acted);
    return answer.state === 'done'
      ? action_result(row, answer.value, !answer.value.ok && answer.value.unclear)
      : failed(SIGNED_OUT, answer.message);
  }

  /** Runs by itself: after a start, and then once each day for each account. */
  start_checks(): void {
    const { cards } = this;
    const run = (): void => {
      try {
        this.runtime.remove_old_key_files();
      } catch (error) {
        console.warn('an old key file could not be removed', error);
      }
      this.checking ??= cards
        .shield_operation(async () => {
          const restored_at = this.runtime.unsettled_restore();
          if (restored_at !== null) {
            this.accounts.after_restore(restored_at);
            await this.cards.close_after_restore(restored_at);
          }
          await this.accounts.check(restored_at !== null);
          // Last, so a stop before this does the work again.
          if (restored_at !== null) this.runtime.restore_is_settled();
        })
        .catch((error: unknown) => console.warn('connection check failed', String(error)))
        .finally(() => (this.checking = null));
    };
    this.timer = setInterval(run, 60 * 60 * 1000);
    this.timer.unref();
    this.copies.start();
    run();
    cards.start_deliveries(async () => {
      // A restored account can turn out to be signed out, so its cards stay.
      if (this.runtime.unsettled_restore() === null) await this.accounts.end_finished_sign_ins();
    });
    void cards
      .shield_operation(() => cards.tell_unknown_outcomes())
      .catch((error: unknown) =>
        console.error('interrupted connection actions could not be told', error),
      );
  }
  /** For a move of the home: nothing changes a login between this and the next action. */
  async rest(): Promise<void> {
    await this.runtime.connector.rest();
  }
  async close(options: StopOptions): Promise<void> {
    if (this.timer) clearInterval(this.timer);
    this.copies.stop();
    try {
      await this.cards.finish_operations(options);
    } finally {
      await this.messages.close();
      await this.discovery.stop();
      await this.runtime.connector.stop();
    }
  }
}

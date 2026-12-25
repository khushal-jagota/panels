import { PlannerError } from '../core/contracts.ts';
import type { StopOptions } from '../lifecycle/contracts.ts';
import type { RequestCardRuntime } from '../request_cards/service.ts';
import type { ConnectionAccount, ConnectionTool } from '../shared/connections.ts';
import { Accounts } from './accounts/index.ts';
import type { AccountsRuntime } from './accounts/index.ts';
import type { AccountRow } from './accounts/data.ts';
import { ConnectionCards } from './cards/index.ts';
import { tool_label } from './cards/logic/card_words.ts';
import { DIRECT_NEEDS_OTHER_WAY } from './connector/client.ts';
import type { ConnectorOutcome, ConnectorTool } from './connector/client.ts';
import { ConnectorUnavailable } from './connector/process.ts';
import type { Connector } from './connector/process.ts';
import { failed, NO_ANSWER, NO_ANSWER_MESSAGE } from './contracts.ts';
import type { ActionAnswer, ActionRequest, ActionResult, AskedTool, Caller } from './contracts.ts';
import { ServiceFiles } from './files/index.ts';
import { Permissions } from './permissions/index.ts';
import type { Permit } from './permissions/index.ts';

/** A service whose own program, such as `git`, acts beside the connector. */
export interface ServiceProgram {
  /** Lines in the list of tools that only the program can use. */
  readonly tools: readonly ConnectorTool[];
  /** What to use in place of `panels service run` for these tools. */
  readonly use_instead: string;
  /** Does one request that a person allowed after the question. */
  perform(permit: Permit): Promise<ConnectorOutcome>;
}
export interface ConnectionRuntime
  extends
    RequestCardRuntime,
    Pick<AccountsRuntime, 'client' | 'service' | 'renewable_logins' | 'seal' | 'unseal' | 'now'> {
  readonly connector: Connector;
  /** Where the connector keeps its files. */
  readonly directory: string;
  /** Removes each file that held a key before, when no backup needs it. */
  remove_old_key_files(): void;
  readonly programs: Readonly<Record<string, ServiceProgram>>;
  /** The time of a restore whose work is not done. */
  unsettled_restore(): number | null;
  restore_is_settled(): void;
}

/** Connected services. An agent or a script calls `run`. A program of a service asks `permissions`. */
export class ConnectionOperations {
  readonly permissions: Permissions;
  readonly accounts: Accounts;
  readonly cards: ConnectionCards;
  readonly files: ServiceFiles;
  private readonly runtime: ConnectionRuntime;
  private checking: Promise<void> | null = null;
  private timer: NodeJS.Timeout | null = null;

  constructor(runtime: ConnectionRuntime) {
    this.runtime = runtime;
    this.cards = new ConnectionCards(runtime);
    this.files = new ServiceFiles(runtime);
    this.permissions = new Permissions({
      database: runtime.database,
      cards: this.cards,
      now: runtime.now,
      perform: async (permit, by_program, asker) =>
        await this.files.hand_over(
          asker,
          await (by_program ? this.perform_by_program(permit) : this.perform(permit)),
        ),
      tools: async (account_id, names) => await this.tools_named(account_id, names),
    });
    this.accounts = new Accounts({ ...runtime, cards: this.cards, permissions: this.permissions });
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
    const listed = await this.runtime.client.tools(row.connector_service, row.mcp_address !== null);
    return [...listed, ...(this.program(row)?.tools ?? [])];
  }
  /** Git works also when the connector does not, so its own lines need no list of the connector. */
  private async tools_named(account_id: string, names: readonly string[]): Promise<AskedTool[]> {
    const row = this.accounts.find(account_id);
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
        `${row.service_name} has no tool ${name}. See \`panels service tools ${row.service}\`.`,
      );
    return tool;
  }

  /** Asks the permissions, acts, and gives the result, the refusal of the service or the card. */
  async run(ctx: Caller, request: ActionRequest): Promise<ActionAnswer> {
    const row = this.accounts.find(request.account);
    const tool = request.tool === null ? null : await this.find_tool(row, request.tool);
    const program = this.program(row);
    if (tool && program?.tools.some((own) => own.tool === tool.tool))
      throw new PlannerError('validation', program.use_instead);
    return await this.cards.shield_operation(async () => {
      const answer = await this.permissions.ask({
        ctx,
        account_id: row.account_id,
        actions: tool ? [tool.tool] : 'request',
        input:
          'principal' in ctx ? this.files.name_files(ctx.principal, request.input) : request.input,
        script: request.script,
      });
      if (answer.state === 'waiting') return answer;
      if (answer.state === 'blocked') throw new PlannerError('agent_forbidden', answer.reason);
      const result = await this.perform(answer.permit);
      return 'principal' in ctx ? await this.files.hand_over(ctx.principal, result) : result;
    });
  }
  /** Only here does an action go to the connector, and only the action of the permit. */
  private async perform(permit: Permit): Promise<ActionResult> {
    const { client } = this.runtime;
    const { actions, input } = permit;
    if (actions !== 'request' && actions.length !== 1)
      throw new Error('The connector does one action at a time.');
    // After a restore, an account waits until this check asked its service.
    if (this.accounts.find(permit.account_id).checked_at === null) await this.checking;
    const row = this.accounts.login_for(permit);
    let outcome: ConnectorOutcome;
    try {
      outcome =
        actions === 'request'
          ? await client.direct(row.connector_service, row.connector_id!, input)
          : await client.run(
              row.connector_service,
              actions[0]!,
              row.connector_id!,
              this.files.without_shown_name(input),
            );
    } catch (error) {
      if (!(error instanceof ConnectorUnavailable)) throw error;
      return failed(NO_ANSWER, NO_ANSWER_MESSAGE);
    }
    // The service already answered, so a fault here must not hide that.
    await this.accounts
      .heard(row, outcome)
      .catch((error: unknown) => console.error('a connection answer was not used', String(error)));
    return action_result(row, outcome);
  }
  private async perform_by_program(permit: Permit): Promise<ActionResult> {
    const row = this.accounts.find(permit.account_id);
    return action_result(row, await this.program(row)!.perform(permit));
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
    run();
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
    try {
      await this.cards.finish_operations(options);
    } finally {
      await this.runtime.connector.stop();
    }
  }
}

function action_result(row: AccountRow, outcome: ConnectorOutcome): ActionResult {
  if (outcome.ok) return { state: 'done', result: outcome.data };
  const { code, message, status, retry_after, link } = outcome;
  if (code === DIRECT_NEEDS_OTHER_WAY)
    return failed(
      code,
      `${row.service_name} does not take direct requests from an account that connects this way. Use its tools: \`panels service tools ${row.service}\`.`,
    );
  return failed(code, message, status, {
    ...(retry_after === null ? {} : { 'retry-after': retry_after }),
    ...(link === null ? {} : { link }),
  });
}

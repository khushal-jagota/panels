/**
 * The connections of a machine while its home is away. It decides with the same rule and acts with
 * the same part as the home. What only the home can do gets one answer: it waits for the home.
 */
import { ToolSearch } from '../search/index.ts';
import { randomUUID } from 'node:crypto';
import { mkdirSync, rmSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { PlannerError } from '../../core/contracts.ts';
import type { OwnedChildProcesses } from '../../lifecycle/contracts.ts';
import type { ConnectionAccount, ConnectionTool } from '../../shared/connections.ts';
import { named_account } from '../accounts/data.ts';
import { act } from '../act.ts';
import { tool_label } from '../cards/logic/card_words.ts';
import { MAXIMUM_ANSWER_BYTES } from '../configuration.ts';
import { ConnectorClient, LOGIN_IS_DEAD } from '../connector/client.ts';
import type { ConnectorTool } from '../connector/client.ts';
import { ConnectorProcess } from '../connector/process.ts';
import type { Connector, ConnectorSettings } from '../connector/process.ts';
import { failed, SIGNED_OUT } from '../contracts.ts';
import type {
  Acted,
  ActionRequest,
  ActionResult,
  FailedAction,
  ProgramAction,
  ProgramAnswer,
} from '../contracts.ts';
import { CONNECTOR_FILE_LINK, takes_a_file } from '../files/logic/links.ts';
import { tool_choice } from '../permissions/logic/choices.ts';
import { decide } from '../permissions/logic/decide.ts';
import { fill_store, new_key, passphrase } from '../vault.ts';
import type { CopiedAccount, Replica } from './contracts.ts';
import { connector_version, replica_hash } from './home.ts';
import { SavedReplica, store_folder } from './saved.ts';
import { RENEWED_ON_MACHINES } from './what_travels.ts';

const USE_THE_PROGRAM = 'Use the program of this service for this, such as git or gh.';
export const WAITS_FOR_HOME = 'waits_for_home';
/** The connector needs about 220 MB, and an agent uses it a few times and then not for long. */
const IDLE_MILLISECONDS = 10 * 60_000;
const LOOKS_AT_AGE_MILLISECONDS = 60 * 60_000;

export interface MachineConnectionsOptions {
  readonly folder: string;
  readonly child_processes: OwnedChildProcesses;
  readonly now?: () => number;
  /** The tools of each program of ours, such as `git`. */
  readonly programs: Readonly<Record<string, readonly ConnectorTool[]>>;
  readonly start?: (settings: () => ConnectorSettings) => Connector;
}
export class MachineConnections {
  private readonly saved: SavedReplica;
  private readonly connector: Connector;
  private readonly client: ConnectorClient;
  private readonly store: string;
  private readonly programs: MachineConnectionsOptions['programs'];
  private changing: Promise<void> = Promise.resolve();
  private idle: NodeJS.Timeout | undefined;
  private readonly looks_at_age: NodeJS.Timeout;
  constructor(options: MachineConnectionsOptions) {
    this.saved = new SavedReplica(options.folder, options.now ?? Date.now);
    this.store = store_folder(options.folder);
    this.programs = options.programs;
    const settings = () => this.settings();
    this.connector =
      options.start?.(settings) ?? new ConnectorProcess(options.child_processes, settings);
    this.client = new ConnectorClient(this.connector);
    const delete_old = () =>
      void this.delete_old().catch((error: unknown) =>
        console.warn('An old copy of the connections was not deleted:', String(error)),
      );
    this.looks_at_age = setInterval(delete_old, LOOKS_AT_AGE_MILLISECONDS);
    this.looks_at_age.unref();
    delete_old();
  }
  /** A copy that is too old goes also when no agent asks for it. */
  private async delete_old(): Promise<void> {
    if (!this.saved.exists() || this.saved.read()) return;
    await this.rest();
    rmSync(this.store, { recursive: true, force: true });
  }
  /** The connector makes an empty store, and the logins of the copy go into it. */
  private settings(): ConnectorSettings {
    const { accounts, mcp_services } = this.copy();
    const key = new_key();
    rmSync(this.store, { recursive: true, force: true });
    mkdirSync(this.store, { recursive: true, mode: 0o700 });
    return {
      directory: this.store,
      encryption_key: passphrase(key),
      renews_only: [...RENEWED_ON_MACHINES],
      fill: () =>
        fill_store(this.store, key, {
          logins: accounts.flatMap(({ login }) => login ?? []),
          mcp_services,
        }),
    };
  }

  // The copy

  /** Goes with each lease. The home answers if its own is another one. */
  hash(): string | null {
    const replica = this.saved.read();
    return replica && replica_hash(replica);
  }
  async keep(replica: Replica): Promise<void> {
    const before = this.saved.read();
    this.saved.write(replica);
    // A new Ticket or a new choice is not in the store, so a running connector stays.
    if (!before || in_store(before) !== in_store(replica)) await this.rest();
  }
  in_contact(): void {
    this.saved.in_contact();
  }
  has_copy(): boolean {
    return this.saved.read() !== null;
  }
  private copy(): Replica {
    const replica = this.saved.read();
    if (!replica)
      throw new PlannerError(
        'validation',
        'The home is away, and this machine has no connections.',
      );
    return replica;
  }

  // The answers

  list(): ConnectionAccount[] {
    return this.copy().accounts.map(shown);
  }
  readonly discovery = new ToolSearch();
  async tools(
    named: string,
    only: string | null = null,
  ): Promise<{ account: ConnectionAccount; tools: ConnectionTool[] }> {
    const replica = this.copy();
    const account = named_account(replica.accounts, named);
    const other = other_version(replica, account);
    if (other) throw new PlannerError('retry_later', other.message);
    const tools = (await this.all_tools(account)).filter(
      ({ tool }) => only === null || tool === only,
    );
    if (only !== null && !tools.length) throw this.no_tool(account, only);
    return {
      account: shown(account),
      tools: tools.map(({ input_schema, ...tool }) => ({
        ...tool,
        label: tool_label(account.service, tool.tool),
        choice: tool_choice(account.permissions, { name: tool.tool, effect: tool.effect }),
        ...(only === null ? {} : { input_schema }),
      })),
    };
  }
  /**
   * With `only_reads`, a request that can change something gives null and does nothing. The account
   * ID is the one that this used: the copy can be another one when the answer is there.
   */
  async run(
    request: ActionRequest,
    only_reads = false,
  ): Promise<{ account_id: string; answer: ActionResult } | null> {
    const replica = this.copy();
    const account = named_account(replica.accounts, request.account);
    const answer = await this.run_on(replica, account, request, only_reads);
    return answer && { account_id: account.account_id, answer };
  }
  private async run_on(
    replica: Replica,
    account: CopiedAccount,
    request: ActionRequest,
    only_reads: boolean,
  ): Promise<ActionResult | null> {
    const other = other_version(replica, account);
    if (other) return other;
    const tool =
      request.tool === null
        ? null
        : (await this.all_tools(account)).find(({ tool }) => tool === request.tool);
    if (tool === undefined) throw this.no_tool(account, request.tool!);
    if (only_reads && tool?.effect !== 'read') return null;
    if (tool && this.programs[account.service]?.some((own) => own.tool === tool.tool))
      throw new PlannerError('validation', USE_THE_PROGRAM);
    const decision = decide(
      { account, dangerous_mode: replica.dangerous_mode },
      {
        actions: tool ? [tool] : 'request',
        input: request.input,
        script: request.script ?? null,
        only_reads: request.only_reads,
      },
    );
    if (decision.state === 'blocked') {
      if (decision.signed_out) return failed(SIGNED_OUT, decision.reason);
      throw new PlannerError('agent_forbidden', decision.reason);
    }
    if (decision.state === 'ask') return waits(account, 'the User must allow this');
    if (takes_a_file(request.input)) return waits(account, 'the file is there');
    if (!account.login) return waits(account, 'its login is only there');
    const { result, outcome } = await this.use(() =>
      act(this.client, account, account.login!.id, tool?.tool ?? null, request.input, async () =>
        tool ? tool.effect === 'read' : /^(GET|HEAD)$/i.test(String(request.input.method)),
      ),
    );
    // The home can still have a newer login, so nothing here says that the login is dead.
    if (outcome && !outcome.ok && (outcome.status === 401 || LOGIN_IS_DEAD.has(outcome.code)))
      return waits(account, 'the login of this machine ended');
    return await this.with_files(result);
  }
  /** What a program of ours must know beside its login. */
  facts_of(service: string): unknown {
    return this.saved.read()?.programs[service] ?? null;
  }
  accounts_of(service: string): readonly CopiedAccount[] {
    return this.saved.read()?.accounts.filter((account) => account.service === service) ?? [];
  }
  /** As `use` of the home. `itself` is Regular Staff in its own work, which only reads. */
  async use_program<T>(
    itself: boolean,
    { account_id, tools, unclear, input }: ProgramAction,
    act: (login: string) => Promise<Acted<T>>,
  ): Promise<Extract<ProgramAnswer<T>, { state: 'done' | 'blocked' }> | FailedAction> {
    const replica = this.copy();
    const account = named_account(replica.accounts, account_id);
    const own = this.programs[account.service] ?? [];
    const named = (from: readonly ConnectorTool[]) =>
      from.filter(({ tool }) => tools.includes(tool));
    let actions = named(own);
    // Git works also when the connector does not.
    if (actions.length !== new Set(tools).size) {
      const other = other_version(replica, account);
      if (other) return other;
      actions = named(await this.all_tools(account));
    }
    if (actions.length !== new Set(tools).size)
      return waits(account, 'this machine does not know what this does');
    if (!itself || account.state !== 'active') {
      const decision = decide(
        { account, dangerous_mode: replica.dangerous_mode },
        { actions, unclear, input, script: null },
      );
      if (decision.state === 'blocked') return decision;
      if (decision.state === 'ask') return waits(account, 'the User must allow this');
    } else if (actions.some(({ effect }) => effect !== 'read'))
      throw new Error('Regular Staff only reads by itself.');
    if (account.program_login === null) return waits(account, 'its login is only there');
    const acted = await act(account.program_login);
    return acted.signed_in
      ? { state: 'done', value: acted.value }
      : waits(account, 'the login of this machine ended');
  }
  private async all_tools(account: CopiedAccount): Promise<readonly ConnectorTool[]> {
    const listed = await this.use(() =>
      this.client.tools(account.connector_service, account.mcp_address !== null),
    );
    return [...listed, ...(this.programs[account.service] ?? [])];
  }
  private no_tool({ service, service_name }: CopiedAccount, tool: string): PlannerError {
    return new PlannerError(
      'not_found',
      `${service_name} has no tool ${tool}. See \`panels service tools ${service}\`.`,
    );
  }
  /** The agent is on this computer, so a file of a service and a large result are a path here. */
  private async with_files(answer: ActionResult): Promise<ActionResult> {
    if (answer.state !== 'done') return answer;
    const files = join(this.store, 'files');
    const text = (JSON.stringify(answer.result) ?? 'null').replace(
      CONNECTOR_FILE_LINK,
      (_link, id) => JSON.stringify(join(files, id)).slice(1, -1),
    );
    if (Buffer.byteLength(text) <= MAXIMUM_ANSWER_BYTES)
      return { state: 'done', result: JSON.parse(text) as unknown };
    const result_file = join(files, `result-${randomUUID()}.json`);
    mkdirSync(files, { recursive: true, mode: 0o700 });
    await writeFile(result_file, text, { mode: 0o600 });
    return {
      state: 'done',
      result: {
        result_file,
        note: 'This is done. The result is large, so it is in this file. The file goes away soon, so copy it if you need it later.',
      },
    };
  }

  // The connector

  private async use<T>(work: () => Promise<T>): Promise<T> {
    await this.changing;
    clearTimeout(this.idle);
    this.idle = setTimeout(() => void this.rest(), IDLE_MILLISECONDS);
    this.idle.unref();
    return await work();
  }
  /** The next use starts with a new store. */
  private async rest(): Promise<void> {
    clearTimeout(this.idle);
    await (this.changing = this.changing.then(() => this.connector.rest()));
  }
  async stop(): Promise<void> {
    clearInterval(this.looks_at_age);
    clearTimeout(this.idle);
    await this.discovery.stop();
    await this.connector.stop();
    rmSync(this.store, { recursive: true, force: true });
  }
}

/** Only this part of the copy is in the store of the connector. */
const in_store = ({ connector_version, accounts, mcp_services }: Replica): string =>
  JSON.stringify([connector_version, accounts.map(({ login }) => login), mcp_services]);
function waits({ service_name }: CopiedAccount, why: string): FailedAction {
  return failed(
    WAITS_FOR_HOME,
    `Nothing was done. The home of Regular Staff is away, and ${service_name} needs it: ${why}.`,
  );
}
/** The names of the tools and the form of a login belong to one version of the connector. */
const other_version = (replica: Replica, account: CopiedAccount): FailedAction | null =>
  replica.connector_version === connector_version()
    ? null
    : waits(account, 'this machine and the home have different versions');
function shown(account: CopiedAccount): ConnectionAccount {
  const { account_id, service, service_name, name, state, permissions } = account;
  return {
    account_id,
    service,
    service_name,
    name,
    auth_type: account.auth_type,
    permission: permissions.permission,
    scripts: [],
    state,
    stopped_at: null,
    updated_at: account.updated_at,
  };
}

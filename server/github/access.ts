/** Which GitHub account one request of `git` or `gh` uses, and if it can go out now. */
import type { Readable } from 'node:stream';
import type { OutgoingHttpHeaders, ServerResponse } from 'node:http';
import type { RequestContext } from '../core/contracts.ts';
import { PlannerError } from '../core/contracts.ts';
import type { Database } from '../core/database/contracts.ts';
import { is_record } from '../core/records.ts';
import type { TicketPullRequest } from '../executor/wire.generated.ts';
import type { ConnectorOutcome } from '../connections/connector/client.ts';
import type { Accounts } from '../connections/accounts/index.ts';
import type { Permissions, Permit } from '../connections/permissions/index.ts';
import { NO_ANSWER, NO_ANSWER_MESSAGE } from '../connections/contracts.ts';
import { github_no_access, github_not_connected } from '../ticket_workspaces/start_failures.ts';
import { authorization, type GitHubClient } from './client.ts';
import * as data from './data.ts';
import type { GitHubAccount } from './data.ts';
import type { AccountRepository } from './contracts.ts';
import { graphql_facts } from './logic/request.ts';
import type { JudgedRequest } from './logic/request.ts';
import { PROGRAM_TOOLS, tools_of } from './logic/tools.ts';
import { ticket_pull_requests, ticket_pull_requests_question } from './pull_requests.ts';
import type { RelayRequest } from './relay/contracts.ts';
import { HomeGitHubRelay } from './relay/home.ts';
import type { RelayDecision } from './relay/home.ts';

const NO_REFUSAL = { status: null, retry_after: null, link: null };
const KNOWN_ACCESS_MS = 10 * 60 * 1000;
const refused = (message: string, status = 403): RelayDecision => ({
  state: 'refused',
  status,
  message: `Regular Staff: ${message}`,
});

/** Who sent the request. A command run and Regular Staff itself have no conversation. */
export interface GitHubCaller {
  /** Null: Regular Staff itself, for a checkout. */
  readonly ctx: RequestContext | null;
  readonly ticket_id: string | null;
}
export interface GitHubAccessRuntime {
  readonly database: Database;
  readonly client: GitHubClient;
  readonly relay: HomeGitHubRelay;
  readonly permissions: Pick<Permissions, 'ask' | 'for_regular_staff'>;
  readonly accounts: Pick<Accounts, 'program_login_for' | 'mark_signed_out' | 'request_sign_in'>;
}

export class HomeGitHubAccess {
  private readonly runtime: GitHubAccessRuntime;
  private readonly known_access = new Map<string, { account_id: string; until: number }>();
  private readonly known_names = new Map<string, { name: string; until: number }>();
  constructor(runtime: GitHubAccessRuntime) {
    this.runtime = runtime;
  }
  async serve(
    caller: GitHubCaller,
    request: RelayRequest,
    source: Readable,
    response: ServerResponse,
    headers: OutgoingHttpHeaders,
  ): Promise<void> {
    await this.runtime.relay.serve(
      request,
      source,
      response,
      async (judged, body) => {
        try {
          return await this.decide(caller, request, judged, body);
        } catch (error) {
          if (error instanceof PlannerError) return refused(error.message);
          throw error;
        }
      },
      headers,
    );
  }
  private async decide(
    caller: GitHubCaller,
    request: RelayRequest,
    judged: JudgedRequest,
    body: Buffer | null,
  ): Promise<RelayDecision> {
    const { permissions } = this.runtime;
    const { account, repository } = await this.choose(caller, request, judged, body);
    if (account?.state !== 'active')
      return await this.without_login(caller, request, judged, repository, account);
    if (caller.ctx === null) {
      if (judged.kind !== 'read')
        return refused('only an agent or a command can change something on GitHub.');
      return this.run(
        request,
        account,
        await this.own_read(account, shown(request, judged, repository)),
        caller,
        repository,
      );
    }
    const sent = home_can_send(request, judged, repository, body);
    const answer = await permissions.ask({
      ctx: caller.ctx,
      account_id: account.account_id,
      actions: tools_of(judged),
      input: sent ?? shown(request, judged, repository),
      after_allow: sent ? 'home_does_it' : 'agent_repeats_it',
    });
    if (answer.state === 'run')
      return this.run(request, account, answer.permit, caller, repository);
    if (answer.state === 'blocked') return refused(answer.reason);
    return refused(
      `The User must allow this. Card ${answer.card_id} waits in the chat. ` +
        (sent
          ? 'After the answer, Regular Staff does it one time and sends you the result. Do not send it again.'
          : 'After the answer you get a message. Then do the same again.'),
    );
  }
  private run(
    request: RelayRequest,
    account: GitHubAccount,
    permit: Permit,
    caller: GitHubCaller,
    repository: string | null,
  ): RelayDecision {
    const login = this.runtime.accounts.program_login_for(permit);
    return {
      state: 'run',
      authorization: authorization(request.host, login),
      explain: async (status) => {
        if (status === 401 && !(await this.runtime.client.login_works(login))) {
          this.runtime.accounts.mark_signed_out(account.account_id);
          if (caller.ctx === null) return repository && this.not_connected(repository);
          return `Regular Staff: ${await this.ask_for_sign_in(caller.ctx, repository, account)}`;
        }
        return caller.ctx === null && repository
          ? github_no_access(repository, account.name ?? 'GitHub')
          : null;
      },
    };
  }
  /** Public code opens without a login. Everything else waits for the person. */
  private async without_login(
    { ctx }: GitHubCaller,
    request: RelayRequest,
    judged: JudgedRequest,
    repository: string | null,
    account: GitHubAccount | null,
  ): Promise<RelayDecision> {
    if (judged.kind !== 'read' || request.host !== 'github.com')
      return refused(await this.ask_for_sign_in(ctx, repository, account));
    return {
      state: 'run',
      authorization: null,
      explain: async () =>
        ctx === null
          ? repository && this.not_connected(repository)
          : `Regular Staff: ${await this.ask_for_sign_in(ctx, repository, account)}`,
    };
  }
  private async ask_for_sign_in(
    ctx: RequestContext | null,
    repository: string | null,
    account: GitHubAccount | null,
  ): Promise<string> {
    if (ctx?.conversationId == null) return 'GitHub is signed out. The User must sign in to it.';
    await this.runtime.accounts.request_sign_in(
      ctx,
      'github',
      repository ? `To work with ${repository}` : 'To work with GitHub',
      account?.account_id ?? null,
    );
    return 'GitHub is signed out, and the User has the request in the chat. You get a message after the sign-in. Then do this again.';
  }
  private not_connected(repository: string): string {
    this.runtime.database.write((tx) => data.repository_needs_sign_in(tx, repository));
    return github_not_connected(repository);
  }

  // Which account

  /**
   * The account that the agent named. Then the account that the repository was added from. Then one
   * that can open the repository. Then the account of the agent's Project, or else the first.
   */
  private async choose(
    caller: GitHubCaller,
    request: RelayRequest,
    judged: JudgedRequest,
    body: Buffer | null,
  ): Promise<{ account: GitHubAccount | null; repository: string | null }> {
    const { database } = this.runtime;
    const accounts = database.read(data.github_accounts);
    const by_id = (id: string | null) => accounts.find(({ account_id }) => account_id === id);
    const facts = request.path.startsWith('/graphql') ? graphql_facts(body) : null;
    const active = accounts.filter(({ state }) => state === 'active');
    let repository = judged.repository ?? facts?.repository ?? null;
    if (judged.repository_id !== null)
      repository = await this.repository_with_id(judged.repository_id, active);
    if (request.account !== null) {
      const wanted = request.account.toLowerCase();
      const named =
        by_id(request.account) ?? accounts.find(({ name }) => name?.toLowerCase() === wanted);
      if (!named)
        throw new PlannerError(
          'not_found',
          `There is no GitHub account ${request.account}. \`panels service list\` shows the accounts.`,
        );
      return { account: named, repository };
    }
    const { project_id, project_account } = database.read((sql) => {
      const project_id = caller.ticket_id && data.project_of_ticket(sql, caller.ticket_id);
      const [main] = caller.ticket_id ? data.repositories_of_ticket(sql, caller.ticket_id) : [];
      const kept = main ? data.account_of_repository(sql, main, project_id) : null;
      return { project_id, project_account: by_id(kept) };
    });
    const usual = project_account?.state === 'active' ? project_account : active[0];
    const order = [...new Set([...(usual ? [usual] : []), ...active])];
    if (repository === null && facts?.ids.length && accounts.length > 1)
      for (const account of order) {
        repository = await this.with_login(account, (login) =>
          this.runtime.client.repository_of_nodes(login, facts.ids),
        );
        if (repository !== null) break;
      }
    if (repository !== null) {
      const name = repository;
      // Its own account counts also when it is signed out, so that no other person acts there.
      const { kept, in_project } = database.read((sql) => ({
        kept: by_id(data.account_of_repository(sql, name, project_id)),
        in_project: data.is_project_repository(sql, name),
      }));
      if (kept) return { account: kept, repository };
      if (in_project || accounts.length > 1) {
        const able = await this.account_that_opens(name, order);
        if (able && in_project)
          database.write((tx) => data.keep_account_of_repository(tx, name, able.account_id));
        if (able) return { account: able, repository };
      }
    }
    return { account: project_account ?? usual ?? accounts[0] ?? null, repository };
  }
  private async repository_with_id(
    id: string,
    accounts: readonly GitHubAccount[],
  ): Promise<string | null> {
    const known = this.known_names.get(id);
    if (known && known.until > Date.now()) return known.name;
    for (const account of accounts) {
      const name = await this.with_login(account, (login) =>
        this.runtime.client.repository_of_id(login, id),
      );
      if (name === null) continue;
      this.known_names.set(id, { name, until: Date.now() + KNOWN_ACCESS_MS });
      return name;
    }
    return null;
  }
  /** One that can push goes before one that can only read, because both can open public code. */
  private async account_that_opens(
    repository: string,
    order: readonly GitHubAccount[],
  ): Promise<GitHubAccount | undefined> {
    const key = repository.toLowerCase();
    const known = this.known_access.get(key);
    const still = order.find(({ account_id }) => account_id === known?.account_id);
    if (still && known!.until > Date.now()) return still;
    const access = await Promise.all(
      order.map((account) =>
        this.with_login(account, (login) => this.runtime.client.access(login, repository)),
      ),
    );
    const place = access.findIndex((found) => found?.push);
    const found = order[place >= 0 ? place : access.findIndex((item) => item !== null)];
    if (found)
      this.known_access.set(key, {
        account_id: found.account_id,
        until: Date.now() + KNOWN_ACCESS_MS,
      });
    return found;
  }
  /** For a read that no agent asked for. */
  private own_read(account: GitHubAccount, input: Record<string, unknown>): Promise<Permit> {
    return this.runtime.permissions.for_regular_staff(
      account.account_id,
      [PROGRAM_TOOLS.read.tool],
      input,
    );
  }
  private async with_login<T>(
    account: GitHubAccount,
    use: (login: string) => Promise<T>,
  ): Promise<T> {
    return await use(this.runtime.accounts.program_login_for(await this.own_read(account, {})));
  }

  // Regular Staff's own use

  /** The repositories of each connected account, with the account that a new Project keeps. */
  async repositories(): Promise<AccountRepository[]> {
    const accounts = this.runtime.database
      .read(data.github_accounts)
      .filter(({ state }) => state === 'active');
    if (accounts.length === 0)
      throw new PlannerError('validation', 'GitHub is not connected. Connect it in Connections.');
    const lists = await Promise.all(
      accounts.map(async (account) => {
        const found = await this.with_login(account, (login) =>
          this.runtime.client.repositories(login),
        );
        const { account_id, name } = account;
        return found.map((repository) => ({ ...repository, account_id, account: name }));
      }),
    );
    const first = new Map<string, AccountRepository>();
    for (const repository of lists.flat())
      if (!first.has(repository.full_name)) first.set(repository.full_name, repository);
    return [...first.values()];
  }
  /** What each connected account finds, or null when GitHub did not answer one of them. */
  async pull_requests(ticket_id: string): Promise<TicketPullRequest[] | null> {
    const accounts = this.runtime.database
      .read(data.github_accounts)
      .filter(({ state }) => state === 'active');
    if (accounts.length === 0) return null;
    const body = ticket_pull_requests_question(ticket_id);
    const answers = await Promise.all(
      accounts.map((account) =>
        this.with_login(account, (login) =>
          this.runtime.client.call(login, { method: 'POST', path: '/graphql', body }),
        ).catch(() => null),
      ),
    );
    const found = new Map<string, TicketPullRequest>();
    for (const answer of answers) {
      if (answer?.status !== 200) return null;
      for (const item of ticket_pull_requests(ticket_id, answer.text)) found.set(item.url, item);
    }
    return [...found.values()];
  }
  /** Sends a change of `gh` that the person allowed after the program ended. */
  perform = async (permit: Permit): Promise<ConnectorOutcome> => {
    const { input } = permit;
    const login = this.runtime.accounts.program_login_for(permit);
    const sent = this.runtime.client.call(login, {
      host: String(input.host),
      method: String(input.method),
      path: String(input.path),
      ...(typeof input.text === 'string'
        ? { body: input.text }
        : input.body == null
          ? {}
          : { body: JSON.stringify(input.body) }),
    });
    const answer = await sent.catch(() => null);
    if (answer === null)
      return { ok: false, ...NO_REFUSAL, code: NO_ANSWER, message: NO_ANSWER_MESSAGE };
    let result: unknown = answer.text;
    try {
      result = JSON.parse(answer.text);
    } catch {
      // Some answers are empty or plain text.
    }
    const errors = is_record(result) && Array.isArray(result.errors) ? result.errors : [];
    // GraphQL says 200 also when it refused the change.
    if (answer.status < 400 && !(String(input.path).startsWith('/graphql') && errors.length))
      return { ok: true, data: result };
    const [first] = errors as Array<{ message?: unknown }>;
    return {
      ok: false,
      ...NO_REFUSAL,
      status: answer.status,
      code: 'github_refused',
      message: String(
        (is_record(result) ? result.message : null) ??
          first?.message ??
          `GitHub answered ${answer.status}.`,
      ),
    };
  };
}

/** The whole request, when the home can send it again itself. A file or a push it cannot. */
function home_can_send(
  { host, method, path }: RelayRequest,
  judged: JudgedRequest,
  repository: string | null,
  body: Buffer | null,
): Record<string, unknown> | null {
  if (judged.kind !== 'api' || host !== 'api.github.com' || body === null) return null;
  const text = body.toString('utf8');
  const named = name_for_card(judged, repository);
  try {
    return {
      ...named,
      host,
      method,
      path,
      body: text === '' ? null : (JSON.parse(text) as unknown),
    };
  } catch {
    return { ...named, host, method, path, text };
  }
}
/** An ID in the address says nothing to a person. */
const name_for_card = (judged: JudgedRequest, repository: string | null) =>
  judged.repository_id === null ? {} : { repository };
/** What the person reads on the card, and what must be equal when the agent does it again. */
function shown(
  request: RelayRequest,
  judged: JudgedRequest,
  repository: string | null,
): Record<string, unknown> {
  if (judged.kind === 'api') {
    const { host, method, path, headers } = request;
    const at = headers.findIndex(
      (name, index) => index % 2 === 0 && name.toLowerCase() === 'content-length',
    );
    const bytes = at < 0 ? null : Number(headers[at + 1]);
    return { ...name_for_card(judged, repository), host, method, path, bytes };
  }
  return {
    repository: judged.repository,
    changes: judged.updates.map(({ ref, before, after }) => ({
      ref,
      before: /^0+$/.test(before) ? null : before,
      after: /^0+$/.test(after) ? null : after,
    })),
  };
}

/** One request of `git` or `gh`: which account, the question, and what the program hears. */
import type { Readable } from 'node:stream';
import { connected_accounts } from '../connections/connected.ts';
import type { ConnectedAccount } from '../connections/connected.ts';
import { NO_ANSWER, NO_ANSWER_MESSAGE } from '../connections/contracts.ts';
import type {
  Acted,
  ConnectorOutcome,
  ProgramAction,
  ProgramAnswer,
} from '../connections/contracts.ts';
import type { ConnectionOperations } from '../connections/service.ts';
import type { RequestContext } from '../core/contracts.ts';
import { PlannerError } from '../core/contracts.ts';
import type { Database } from '../core/database/contracts.ts';
import { HttpError } from '../core/http/errors.ts';
import { NotTaken } from '../core/http/not_taken.ts';
import { is_record } from '../core/records.ts';
import type { TicketPullRequest } from '../executor/wire.generated.ts';
import { github_no_access, github_not_connected } from '../ticket_workspaces/start_failures.ts';
import { AccountChoice } from './account_choice.ts';
import type { ChoiceFacts } from './account_choice.ts';
import { authorization, limited_until } from './client.ts';
import type { GitHubAnswer, GitHubClient } from './client.ts';
import * as data from './data.ts';
import type { AccountRepository } from './contracts.ts';
import { ADDRESS_REFUSED, plain_path } from './logic/address.ts';
import type { JudgedRequest } from './logic/request.ts';
import { PROGRAM_TOOLS, tools_of } from './logic/tools.ts';
import {
  branch_rules_path,
  checks_answer,
  checks_question,
  required_by_rules,
} from './pull_request_checks.ts';
import type { FoundChecks, PullRequestName } from './pull_request_checks.ts';
import { ticket_pull_requests, ticket_pull_requests_question } from './pull_requests.ts';
import type { CommitAuthor, RelayRequest } from './relay/contracts.ts';
import type {
  HeldAnswer,
  HomeGitHubRelay,
  Refusal,
  RelayOutput,
  SendWithLogin,
} from './relay/home.ts';

const NO_REFUSAL = { status: null, retry_after: null, link: null, unclear: false };
const NO_ACCESS = [401, 403, 404];
const refused = (message: string, status = 403): Refusal => ({
  status,
  message: `Regular Staff: ${message}`,
});

/** Who sent the request. A command run and Regular Staff itself have no conversation. */
export interface GitHubCaller {
  /** Null: Regular Staff itself, for a checkout. */
  readonly ctx: RequestContext | null;
  readonly ticket_id: string | null;
}
export interface SeenChecks {
  readonly checks: FoundChecks;
  /** Null: GitHub did not give the rules. */
  readonly rules: BranchRules | null;
}
/** The checks that the rules of a target branch require. */
export interface BranchRules {
  readonly branch: string;
  readonly required: readonly string[];
}
export type ChecksLook =
  /** In the order of the question. Null: the account cannot see that pull request. */
  | { readonly state: 'answered'; readonly pulls: readonly (SeenChecks | null)[] }
  | { readonly state: 'limited'; readonly until: number }
  /** Signed out, or not allowed. */
  | { readonly state: 'refused'; readonly words: string };
export interface GitHubAccessRuntime {
  readonly client: GitHubClient;
  readonly relay: Pick<HomeGitHubRelay, 'serve'>;
  readonly connections: Pick<ConnectionOperations, 'use' | 'ask_for_sign_in'>;
  readonly facts: ChoiceFacts;
  /** GitHub did not open this repository without a login. */
  needs_sign_in(repository: string): void;
}

/** The home and a machine with a copy both answer `git` and `gh` with this. */
export class GitHubAccess {
  protected readonly runtime: GitHubAccessRuntime;
  protected readonly choice: AccountChoice;
  constructor(runtime: GitHubAccessRuntime) {
    this.runtime = runtime;
    const { client, facts } = runtime;
    this.choice = new AccountChoice({
      ...{ client, facts },
      with_login: (account, ask) => this.with_login(account, ask),
    });
  }
  async serve(
    caller: GitHubCaller,
    came: RelayRequest,
    source: Readable,
    output: RelayOutput,
  ): Promise<void> {
    await this.runtime.relay.serve(came, source, output, async (request, judged, body, send) => {
      try {
        return await this.answer(caller, request, judged, body, send);
      } catch (error) {
        // All come before anything goes to GitHub, also when the home pauses or stops. A machine
        // that hears "not taken" does the same with its copy.
        if (error instanceof NotTaken) throw error;
        if (error instanceof PlannerError || error instanceof HttpError)
          return refused(error.message);
        throw error;
      }
    });
  }
  /** Null when the program got the answer of GitHub. */
  private async answer(
    caller: GitHubCaller,
    request: RelayRequest,
    judged: JudgedRequest,
    body: Buffer | null,
    send: SendWithLogin,
  ): Promise<Refusal | null> {
    const { ctx, ticket_id } = caller;
    const { account, repository } = await this.choice.choose(ticket_id, request, judged, body);
    if (account?.state !== 'active')
      return await this.without_login(ctx, request, judged, repository, account, send);
    if (ctx === null && judged.kind !== 'read')
      return refused('only an agent or a command can change something on GitHub.');
    const sent = home_can_send(request, judged, repository, body);
    const pass = async (answer: HeldAnswer): Promise<Refusal | null> => {
      // A checkout reads one line of words, and not the page of GitHub.
      if (ctx === null && repository && NO_ACCESS.includes(answer.status))
        return {
          status: answer.status,
          message: github_no_access(repository, account.name ?? 'GitHub'),
        };
      await answer.pass_on();
      return null;
    };
    const used = await this.runtime.connections.use(
      ctx,
      {
        account_id: account.account_id,
        tools: tools_of(judged),
        unclear: judged.unclear,
        input: sent ?? shown(request, judged, repository),
        after_allow: sent ? 'home_does_it' : 'agent_repeats_it',
        sign_in_reason: reason_for(repository),
      },
      async (login): Promise<Acted<Refusal | null>> => {
        const answer = await send(authorization(request.host, login));
        return answer.status === 401
          ? { signed_in: false, pass_on: () => pass(answer) }
          : { signed_in: true, value: await pass(answer) };
      },
    );
    switch (used.state) {
      case 'done':
        return used.value;
      case 'blocked':
        return refused(used.reason);
      case 'signed_out':
        return ctx === null && repository
          ? { status: 401, message: this.not_connected(repository) }
          : refused(used.message, 401);
      case 'waiting':
        return refused(
          `The User must allow this. Card ${used.card_id} waits in the chat. ` +
            (sent
              ? 'After the answer, Regular Staff does it one time and sends you the result. Do not send it again.'
              : 'After the answer you get a message. Then do the same again.'),
        );
    }
  }
  /** Public code opens without a login. Everything else waits for the person. */
  private async without_login(
    ctx: RequestContext | null,
    request: RelayRequest,
    judged: JudgedRequest,
    repository: string | null,
    account: ConnectedAccount | null,
    send: SendWithLogin,
  ): Promise<Refusal | null> {
    const ask = async (): Promise<string> =>
      await this.runtime.connections.ask_for_sign_in(
        ctx,
        'github',
        reason_for(repository),
        account?.account_id ?? null,
      );
    if (judged.kind !== 'read' || request.host !== 'github.com') return refused(await ask());
    const answer = await send(null);
    if (!NO_ACCESS.includes(answer.status)) {
      await answer.pass_on();
      return null;
    }
    const { status } = answer;
    return ctx === null && repository
      ? { status, message: this.not_connected(repository) }
      : refused(await ask(), status);
  }
  private not_connected(repository: string): string {
    this.runtime.needs_sign_in(repository);
    return github_not_connected(repository);
  }
  protected async read<T>(
    ctx: RequestContext | null,
    { account_id }: ConnectedAccount,
    input: ProgramAction['input'],
    ask: (login: string) => Promise<T>,
  ): Promise<ProgramAnswer<T>> {
    return await this.runtime.connections.use(
      ctx,
      {
        account_id,
        tools: [PROGRAM_TOOLS.read.tool],
        input,
        after_allow: 'agent_repeats_it',
        sign_in_reason: reason_for(null),
      },
      async (login) => ({ signed_in: true, value: await ask(login) }),
    );
  }
  /** For a read that no agent asked for. */
  protected async with_login<T>(
    account: ConnectedAccount,
    ask: (login: string) => Promise<T>,
  ): Promise<T> {
    const used = await this.read(null, account, {}, ask);
    if (used.state !== 'done') throw new PlannerError('validation', 'GitHub is signed out.');
    return used.value;
  }
}

/** What Regular Staff itself does with GitHub, beside the agents. Only the home needs it. */
export class HomeGitHubAccess extends GitHubAccess {
  private readonly database: Database;
  private readonly client: GitHubClient;
  constructor(
    database: Database,
    runtime: Pick<GitHubAccessRuntime, 'client' | 'relay' | 'connections'>,
  ) {
    super({
      ...runtime,
      facts: data.home_choice_facts(database),
      needs_sign_in: (repository) =>
        database.write((tx) => data.repository_needs_sign_in(tx, repository)),
    });
    this.database = database;
    this.client = runtime.client;
  }
  private active_accounts(): ConnectedAccount[] {
    return this.database
      .read((sql) => connected_accounts(sql, 'github'))
      .filter(({ state }) => state === 'active');
  }
  /**
   * The repositories of each connected account, with the account that a new Project keeps. An agent
   * needs the permission of each account, and `not_listed` says why one is not in its list.
   */
  async repositories(
    ctx: RequestContext | null,
  ): Promise<{ repositories: AccountRepository[]; not_listed: string[] }> {
    const accounts = this.active_accounts();
    if (accounts.length === 0)
      throw new PlannerError('validation', 'GitHub is not connected. Connect it in Connections.');
    const not_listed: string[] = [];
    const lists = await Promise.all(
      accounts.map(async (account) => {
        const { account_id, name } = account;
        const input = { list: 'The repositories that this account can change' };
        const used = await this.read(ctx, account, input, (login) =>
          this.client.repositories(login),
        );
        if (used.state !== 'done') {
          not_listed.push(`${name ?? 'GitHub'}: ${not_read(used)}`);
          return [];
        }
        return used.value.map((repository) => ({ ...repository, account_id, account: name }));
      }),
    );
    if (not_listed.length === accounts.length)
      throw new PlannerError('agent_forbidden', not_listed.join('\n'));
    const first = new Map<string, AccountRepository>();
    for (const repository of lists.flat())
      if (!first.has(repository.full_name)) first.set(repository.full_name, repository);
    return { repositories: [...first.values()], not_listed };
  }
  async read_skill_archive(repository: string, ref: string) {
    const named = { repository, repository_id: null };
    const { account } = await this.choice.choose(null, { account: null, path: '' }, named, null);
    const revision = encodeURIComponent(ref);
    if (account?.state !== 'active')
      return this.client.download_archive(
        `https://codeload.github.com/${repository}/zip/${revision}`,
      );
    const answer = await this.with_login(account, (login) =>
      this.client.call(login, { path: `/repos/${repository}/zipball/${revision}` }),
    );
    if (answer.status !== 302 || !answer.headers.location)
      return { status: answer.status, stream: null };
    return this.client.download_archive(answer.headers.location);
  }
  /** Null when no connected account can answer. No login of this computer takes its place. */
  async branch_heads(
    repository: string,
    starts: readonly string[],
  ): Promise<ReadonlyMap<string, string> | null> {
    const named = { repository, repository_id: null };
    const { account } = await this.choice.choose(null, { account: null, path: '' }, named, null);
    if (account?.state !== 'active') return null;
    return await this.with_login(account, (login) =>
      this.client.branch_heads(login, repository, starts),
    ).catch(() => null);
  }
  /** What each connected account finds, or null when GitHub did not answer one of them. */
  async pull_requests(ticket_id: string): Promise<TicketPullRequest[] | null> {
    const accounts = this.active_accounts();
    if (accounts.length === 0) return null;
    const body = ticket_pull_requests_question(ticket_id);
    const answers = await Promise.all(
      accounts.map((account) =>
        this.with_login(account, (login) =>
          this.client.call(login, { method: 'POST', path: '/graphql', body }),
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
  /** The account that this cloud computer works with, or null when none is signed in. */
  async commit_author(machine_id: string): Promise<CommitAuthor | null> {
    const { ticket_id, repository, account_id } = this.database.read((sql) =>
      data.work_of_cloud_computer(sql, machine_id),
    );
    const named = { repository, repository_id: null };
    const { account } = await this.choice.choose(
      ticket_id,
      { account: account_id, path: '' },
      named,
      null,
    );
    if (account?.state !== 'active') return null;
    return await this.with_login(account, (login) => this.client.commit_author(login));
  }
  /** The account that the agent's own `gh` would use there. */
  async account_for_checks(ctx: RequestContext, { repository }: PullRequestName): Promise<string> {
    const ticket_id = ctx.principal.kind === 'ticket' ? ctx.principal.id : null;
    const named = { repository, repository_id: null };
    const { account } = await this.choice.choose(
      ticket_id,
      { account: null, path: '' },
      named,
      null,
    );
    if (account?.state === 'active') return account.account_id;
    const reason = reason_for(repository);
    throw new PlannerError(
      'agent_forbidden',
      await this.runtime.connections.ask_for_sign_in(
        ctx,
        'github',
        reason,
        account?.account_id ?? null,
      ),
    );
  }
  /** One question for all. `rules` are those from an earlier look. Without a caller, the home looks. */
  async look_at_checks(
    ctx: RequestContext | null,
    account_id: string,
    pulls: readonly (PullRequestName & { readonly rules: BranchRules | null })[],
    signal: AbortSignal,
  ): Promise<ChecksLook> {
    const signed_out = 'GitHub is signed out. The User must sign in to it.';
    if (!this.active_accounts().some((account) => account.account_id === account_id))
      return { state: 'refused', words: signed_out };
    const { client } = this.runtime;
    const used = await this.runtime.connections.use(
      ctx,
      {
        account_id,
        tools: [PROGRAM_TOOLS.read.tool],
        input: { checks: pulls.map(({ repository, number }) => `${repository}#${number}`) },
        after_allow: 'agent_repeats_it',
        sign_in_reason: reason_for(pulls[0]!.repository),
      },
      async (login): Promise<Acted<ChecksLook>> => {
        const body = checks_question(pulls);
        const answer = await client.call(login, { method: 'POST', path: '/graphql', body, signal });
        if (answer.status === 401)
          return {
            signed_in: false,
            // The login still works, so this is no answer about the checks.
            pass_on: () => {
              throw new Error('GitHub answered 401.');
            },
          };
        const until = limited_until(answer);
        if (until !== null) return { signed_in: true, value: { state: 'limited', until } };
        if (answer.status !== 200) throw new Error(`GitHub answered ${answer.status}.`);
        const found = checks_answer(pulls.length, answer.text);
        const seen = await Promise.all(
          found.map(async (checks, index) => {
            const { repository, rules } = pulls[index]!;
            return (
              checks && {
                checks,
                // A pull request can get another target branch.
                rules:
                  rules?.branch === checks.target_branch
                    ? rules
                    : await this.branch_rules(login, repository, checks.target_branch, signal),
              }
            );
          }),
        );
        return { signed_in: true, value: { state: 'answered', pulls: seen } };
      },
    );
    return used.state === 'done' ? used.value : { state: 'refused', words: not_read(used) };
  }
  private async branch_rules(
    login: string,
    repository: string,
    branch: string,
    signal: AbortSignal,
  ): Promise<BranchRules | null> {
    const path = branch_rules_path(repository, branch);
    const answer = await this.runtime.client.call(login, { path, signal }).catch(() => null);
    if (answer === null || limited_until(answer) !== null) return null;
    if (answer.status === 200) return { branch, required: required_by_rules(answer.text) };
    // A private repository without a paid plan has no rules, and GitHub says 403.
    return NO_ACCESS.includes(answer.status) ? { branch, required: [] } : null;
  }
}

function not_read(answer: Exclude<ProgramAnswer<unknown>, { state: 'done' }>): string {
  if (answer.state === 'blocked') return answer.reason;
  if (answer.state === 'signed_out') return answer.message;
  return `The User must allow this. Card ${answer.card_id} waits in the chat. After the answer you get a message. Then do the same again.`;
}
const reason_for = (repository: string | null): string =>
  repository ? `To work with ${repository}` : 'To work with GitHub';

/** Sends a change of `gh` that the person allowed after the program ended. */
export async function send_allowed(
  client: Pick<GitHubClient, 'call'>,
  login: string,
  input: Readonly<Record<string, unknown>>,
): Promise<Acted<ConnectorOutcome>> {
  const [host, method, path] = [input.host, input.method, input.path].map(String) as [
    string,
    string,
    string,
  ];
  // The person read this address on a card that an earlier release can have made.
  if (plain_path(host, path) !== path)
    return {
      signed_in: true,
      value: { ok: false, ...NO_REFUSAL, code: 'address_refused', message: ADDRESS_REFUSED },
    };
  const answer = await client
    .call(login, {
      ...{ host, method, path },
      ...(typeof input.text === 'string'
        ? { body: input.text }
        : input.body == null
          ? {}
          : { body: JSON.stringify(input.body) }),
    })
    .catch(() => null);
  if (answer === null)
    return {
      signed_in: true,
      value: {
        ok: false,
        ...NO_REFUSAL,
        code: NO_ANSWER,
        message: NO_ANSWER_MESSAGE,
        unclear: true,
      },
    };
  const value = outcome_of(path, answer);
  return answer.status === 401
    ? { signed_in: false, pass_on: () => value }
    : { signed_in: true, value };
}
function outcome_of(path: string, { status, text }: GitHubAnswer): ConnectorOutcome {
  let result: unknown = text;
  try {
    result = JSON.parse(text);
  } catch {
    // Some answers are empty or plain text.
  }
  const errors = is_record(result) && Array.isArray(result.errors) ? result.errors : [];
  // GraphQL says 200 also when it refused the change.
  if (status < 400 && !(path.startsWith('/graphql') && errors.length))
    return { ok: true, data: result };
  const [first] = errors as Array<{ message?: unknown }>;
  return {
    ok: false,
    ...NO_REFUSAL,
    status,
    unclear: status >= 500,
    code: 'github_refused',
    message: String(
      (is_record(result) ? result.message : null) ?? first?.message ?? `GitHub answered ${status}.`,
    ),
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
    repository: judged.repository ?? `${request.host}${request.path}`,
    ...(judged.unclear
      ? { not_readable: 'Regular Staff cannot read what this push changes.' }
      : {}),
    changes: judged.updates.map(({ ref, before, after }) => ({
      ref,
      before: /^0+$/.test(before) ? null : before,
      after: /^0+$/.test(after) ? null : after,
    })),
  };
}

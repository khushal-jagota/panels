/** Which GitHub account one request uses. What the home knows comes from outside. */
import type { ConnectedAccount } from '../connections/connected.ts';
import { PlannerError } from '../core/contracts.ts';
import type { GitHubClient } from './client.ts';
import { same_repository } from './logic/repository.ts';
import { graphql_facts } from './logic/request.ts';
import type { JudgedRequest } from './logic/request.ts';
import type { RelayRequest } from './relay/contracts.ts';

const KNOWN_ACCESS_MS = 10 * 60 * 1000;

export interface ChoiceFacts {
  accounts(): readonly ConnectedAccount[];
  /** The account of the main repository of this Ticket. */
  project_account(ticket_id: string | null): string | null;
  /** The account that a Project keeps for it. The Project of this Ticket goes first. */
  repository(
    name: string,
    ticket_id: string | null,
  ): { readonly account_id: string | null; readonly in_project: boolean };
  /** The Projects with this repository use this account from now on. */
  keep(repository: string, account_id: string): void;
}
/** The part of the Projects that a choice needs. It travels to a machine as it is. */
export interface ProjectFacts {
  readonly repositories: readonly {
    readonly project_id: string;
    readonly name: string;
    readonly account_id: string | null;
  }[];
  readonly tickets: Readonly<
    Record<string, { readonly project_id: string | null; readonly repository: string | null }>
  >;
}
export function choice_facts(source: {
  accounts(): readonly ConnectedAccount[];
  projects(ticket_id: string | null): ProjectFacts;
  keep: ChoiceFacts['keep'];
}): ChoiceFacts {
  const repository: ChoiceFacts['repository'] = (name, ticket_id) => {
    const { repositories, tickets } = source.projects(ticket_id);
    const project_id = ticket_id === null ? null : tickets[ticket_id]?.project_id;
    const same = repositories.filter((row) => same_repository(row.name, name));
    const kept = same.filter(({ account_id }) => account_id !== null);
    const { account_id = null } =
      kept.find((row) => row.project_id === project_id) ?? kept[0] ?? {};
    return { account_id, in_project: same.length > 0 };
  };
  return {
    accounts: source.accounts,
    keep: source.keep,
    repository,
    project_account(ticket_id) {
      const main = ticket_id && source.projects(ticket_id).tickets[ticket_id]?.repository;
      return main ? repository(main, ticket_id).account_id : null;
    },
  };
}
export interface AccountChoiceParts {
  readonly client: Pick<GitHubClient, 'access' | 'repository_of_id' | 'repository_of_nodes'>;
  readonly facts: ChoiceFacts;
  with_login<T>(account: ConnectedAccount, ask: (login: string) => Promise<T>): Promise<T>;
}
export class AccountChoice {
  private readonly parts: AccountChoiceParts;
  private readonly known_access = new Map<string, { account_id: string; until: number }>();
  private readonly known_names = new Map<string, { name: string; until: number }>();
  constructor(parts: AccountChoiceParts) {
    this.parts = parts;
  }
  /**
   * The account that the agent named. Then the account that the repository was added from. Then one
   * that can open the repository. Then the account of the agent's Project, or else the first.
   */
  async choose(
    ticket_id: string | null,
    request: Pick<RelayRequest, 'account' | 'path'>,
    judged: Pick<JudgedRequest, 'repository' | 'repository_id'>,
    body: Buffer | null,
  ): Promise<{ account: ConnectedAccount | null; repository: string | null }> {
    const { facts } = this.parts;
    const accounts = facts.accounts();
    const by_id = (id: string | null) => accounts.find(({ account_id }) => account_id === id);
    const asked = request.path.startsWith('/graphql') ? graphql_facts(body) : null;
    const active = accounts.filter(({ state }) => state === 'active');
    let repository = judged.repository ?? asked?.repository ?? null;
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
    const project_account = by_id(facts.project_account(ticket_id));
    const usual = project_account?.state === 'active' ? project_account : active[0];
    const order = [...new Set([...(usual ? [usual] : []), ...active])];
    if (repository === null && asked?.ids.length && accounts.length > 1)
      for (const account of order) {
        repository = await this.parts.with_login(account, (login) =>
          this.parts.client.repository_of_nodes(login, asked.ids),
        );
        if (repository !== null) break;
      }
    if (repository !== null) {
      const name = repository;
      // Its own account counts also when it is signed out, so that no other person acts there.
      const { account_id, in_project } = facts.repository(name, ticket_id);
      const kept = by_id(account_id);
      if (kept) return { account: kept, repository };
      if (in_project || accounts.length > 1) {
        const able = await this.account_that_opens(name, order);
        if (able && in_project) facts.keep(name, able.account_id);
        if (able) return { account: able, repository };
      }
    }
    return { account: project_account ?? usual ?? accounts[0] ?? null, repository };
  }
  private async repository_with_id(
    id: string,
    accounts: readonly ConnectedAccount[],
  ): Promise<string | null> {
    const known = this.known_names.get(id);
    if (known && known.until > Date.now()) return known.name;
    for (const account of accounts) {
      const name = await this.parts.with_login(account, (login) =>
        this.parts.client.repository_of_id(login, id),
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
    order: readonly ConnectedAccount[],
  ): Promise<ConnectedAccount | undefined> {
    const key = repository.toLowerCase();
    const known = this.known_access.get(key);
    const still = order.find(({ account_id }) => account_id === known?.account_id);
    if (still && known!.until > Date.now()) return still;
    const access = await Promise.all(
      order.map((account) =>
        this.parts.with_login(account, (login) => this.parts.client.access(login, repository)),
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
}

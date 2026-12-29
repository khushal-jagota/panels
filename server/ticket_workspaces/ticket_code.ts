/** The Code of a Ticket at the home: what its machine last said, and the repositories on their way. */
import { isDeepStrictEqual } from 'node:util';
import { PlannerError } from '../core/contracts.ts';
import type { Clock } from '../core/clock.ts';
import type { Database } from '../core/database/index.ts';
import type { ReadSql } from '../core/database/contracts.ts';
import type { HomeExecutorRegistry } from '../executor/registry.ts';
import type { TicketCodeRequest, TicketCodeResult } from '../executor/wire.generated.ts';
import { WORKTREE_DIRECTORY } from '../files/logic/ticket_folder.ts';
import type { HomeGitHubAccess } from '../github/access.ts';
import { github_repository, same_repository } from '../github/logic/repository.ts';
import { readProject } from '../projects/data/index.ts';
import type { CodePullRequest, TicketCode, TicketCodeRepository } from '../shared/ticketCode.ts';
import { apply } from '../tickets/core/apply.ts';
import { read_ticket } from '../tickets/data/index.ts';
import {
  addable_repositories,
  read_ticket_code,
  read_ticket_repositories,
} from '../tickets/data/repositories.ts';
import { added_repository_notice } from './contracts.ts';
import { main_repository_name, read_ticket_workspace_repository } from './repository.ts';

const READ_LIMIT_SECONDS = 60;
/** The first copy of a large repository takes minutes, and longer on a slow line. */
const PREPARE_LIMIT_SECONDS = 60 * 60;
const READ_AGAIN_AFTER_SECONDS = 15;

type Known = Pick<TicketCodeResult, 'checkouts' | 'pull_requests'>;
type Added = { readonly state: 'getting' | 'waiting' } | { readonly failure: string };

export class TicketCodeService {
  private readonly database: Database;
  private readonly clock: Clock;
  private readonly registry: Pick<HomeExecutorRegistry, 'ask_ticket_code'> | null;
  private readonly github: Pick<HomeGitHubAccess, 'pull_requests'> | null;
  /** By Ticket and repository name. A restart of the server forgets it, and nothing is lost. */
  private readonly added = new Map<string, Map<string, Added>>();
  private readonly reads = new Map<string, { at: number; running: boolean }>();
  private readonly later = new Map<string, NodeJS.Timeout>();
  private closed = false;
  constructor(
    database: Database,
    clock: Clock,
    registry: Pick<HomeExecutorRegistry, 'ask_ticket_code'> | null,
    github: Pick<HomeGitHubAccess, 'pull_requests'> | null,
  ) {
    this.database = database;
    this.clock = clock;
    this.registry = registry;
    this.github = github;
  }
  close(): void {
    this.closed = true;
    for (const timer of this.later.values()) clearTimeout(timer);
  }

  /** The last answer at once. A newer one changes the Ticket, so a screen reads it again. */
  read(ticket_id: string): TicketCode {
    const code = this.database.read((sql) => this.code(sql, ticket_id));
    void this.refresh(ticket_id);
    return code;
  }
  /** Returns before the checkout is there. `notice` goes to a Worker that did not ask for it. */
  add(ticket_id: string, name: string, notice: boolean): TicketCode {
    const now = this.clock.nowUnix();
    const added = this.database.write((tx) => {
      const { project_id } = read_ticket(tx, ticket_id);
      return apply(tx, 'repository_added', ticket_id, { project_id, name, now });
    });
    // Its own spelling, not that of the caller.
    const repository = this.database
      .read((sql) => read_ticket_repositories(sql, ticket_id))
      .find((item) => item.name.toLowerCase() === name.toLowerCase())!;
    if (added || this.states(ticket_id).get(repository.name) !== undefined)
      void this.prepare(ticket_id, repository.name, notice);
    return this.database.read((sql) => this.code(sql, ticket_id));
  }

  remove(ticket_id: string, name: string): TicketCode {
    const { repositories } = this.database.read((sql) => this.code(sql, ticket_id));
    const found = repositories.find(
      (item) => item.folder === item.name && item.name.toLowerCase() === name.toLowerCase(),
    );
    if (!found)
      throw new PlannerError('validation', `${name} is not a further repository of this Ticket.`);
    this.database.write((tx) =>
      apply(tx, 'repository_removed', ticket_id, {
        name: found.name,
        now: this.clock.nowUnix(),
      }),
    );
    this.added.get(ticket_id)?.delete(found.name);
    return this.database.read((sql) => this.code(sql, ticket_id));
  }

  private states(ticket_id: string): Map<string, Added> {
    let states = this.added.get(ticket_id);
    if (!states) this.added.set(ticket_id, (states = new Map()));
    return states;
  }
  private async prepare(
    ticket_id: string,
    name: string,
    notice: boolean,
    on_failure: 'remove' | 'wait' = 'remove',
  ): Promise<void> {
    const states = this.states(ticket_id);
    const before = states.get(name);
    if (before && 'state' in before && before.state === 'getting') return;
    states.set(name, { state: 'getting' });
    let answer: TicketCodeResult | null = null;
    try {
      answer = await this.ask(ticket_id, 'prepare', PREPARE_LIMIT_SECONDS, { name, notice });
    } catch (error) {
      console.warn(`Cannot get ${name} for ${ticket_id}`, error);
    }
    if (this.closed) return;
    if (answer === null || (answer.error !== null && on_failure === 'wait'))
      states.set(name, { state: 'waiting' });
    else if (answer.error === null) states.delete(name);
    else {
      states.set(name, { failure: answer.error });
      this.database.write((tx) =>
        apply(tx, 'repository_removed', ticket_id, { name, now: this.clock.nowUnix() }),
      );
      return;
    }
    this.save(ticket_id, null);
    this.reads.delete(ticket_id);
    await this.refresh(ticket_id, false);
  }
  /** The read after a `prepare` never asks for another one, so the two cannot go round. */
  private async refresh(ticket_id: string, prepare_missing = true): Promise<void> {
    const now = this.clock.nowUnix();
    const last = this.reads.get(ticket_id);
    if (last && (last.running || now - last.at < READ_AGAIN_AFTER_SECONDS)) {
      // What changed since the last read is not in it, and perhaps nothing else asks again.
      if (!this.later.has(ticket_id))
        this.later.set(
          ticket_id,
          setTimeout(() => {
            this.later.delete(ticket_id);
            void this.refresh(ticket_id);
          }, READ_AGAIN_AFTER_SECONDS * 1000).unref(),
        );
      return;
    }
    this.reads.set(ticket_id, { at: now, running: true });
    try {
      const [answer, pull_requests] = await Promise.all([
        this.ask(ticket_id, 'read', READ_LIMIT_SECONDS),
        this.github?.pull_requests(ticket_id) ?? null,
      ]);
      if (this.closed || answer === null) return;
      if (answer.error !== null) throw new Error(answer.error);
      const { known, further } = this.database.read((sql) => ({
        known: read_known(sql, ticket_id),
        further: read_ticket_repositories(sql, ticket_id),
      }));
      const states = this.states(ticket_id);
      for (const { name } of further)
        if (answer.checkouts.some((checkout) => checkout.name === name)) {
          const state = states.get(name);
          if (state && 'state' in state && state.state === 'waiting') states.delete(name);
        }
        // The first start took the list before the Ticket got this one.
        else if (prepare_missing && answer.checkouts.length && !states.has(name))
          void this.prepare(ticket_id, name, true, 'wait');
      const next: Known = {
        checkouts: answer.checkouts,
        // GitHub can be silent for a moment. What it said last is still the best answer.
        pull_requests: pull_requests ?? known?.pull_requests ?? null,
      };
      if (!isDeepStrictEqual(known, next)) this.save(ticket_id, next);
    } catch (error) {
      if (!this.closed) console.warn(`Cannot read the code of ${ticket_id}`, error);
    } finally {
      this.reads.set(ticket_id, { at: this.clock.nowUnix(), running: false });
    }
  }
  /** Null keeps the last answer, and still tells the open screens to read again. */
  private save(ticket_id: string, code: Known | null): void {
    this.database.write((tx) =>
      apply(tx, 'code_read', ticket_id, {
        code_json: code && JSON.stringify(code),
        now: this.clock.nowUnix(),
      }),
    );
  }
  private async ask(
    ticket_id: string,
    operation: TicketCodeRequest['operation'],
    limit_seconds: number,
    added?: { readonly name: string; readonly notice: boolean },
  ): Promise<TicketCodeResult | null> {
    if (!this.registry) return null;
    const { machine_id, repository } = this.database.read((sql) => {
      const ticket = read_ticket(sql, ticket_id);
      const name =
        ticket.project_id === null
          ? undefined
          : main_repository_name(readProject(sql, ticket.project_id));
      const repository = read_ticket_workspace_repository(sql, ticket_id);
      return {
        machine_id: ticket.machine_id,
        repository: {
          ...repository,
          name,
          // Each one has its own request, because only that one knows whether the Worker must hear.
          ...(added && { further: repository.further?.filter((item) => item.name === added.name) }),
        },
      };
    });
    return this.registry.ask_ticket_code(
      machine_id,
      {
        ticket_id,
        operation,
        repository,
        ...(added?.notice ? { notice: added_repository_notice(added.name) } : {}),
      },
      limit_seconds,
    );
  }
  private code(sql: ReadSql, ticket_id: string): TicketCode {
    const ticket = read_ticket(sql, ticket_id);
    const known = read_known(sql, ticket_id);
    const states = this.added.get(ticket_id);
    const main =
      ticket.project_id === null
        ? undefined
        : readProject(sql, ticket.project_id).repositories.find(
            ({ ticket_use }) => ticket_use === 'main',
          );
    const pull_requests = new Set(known?.pull_requests ?? []);
    const take = (matches: (repository: string) => boolean): CodePullRequest[] =>
      [...pull_requests]
        // A pull request of a fork can go to the original, so its own side counts too.
        .filter(({ repository, head_repository }) =>
          [repository, head_repository].some((name) => name !== null && matches(name)),
        )
        .map((item) => {
          pull_requests.delete(item);
          const { repository: _, head_repository: _head, ...shown } = item;
          return shown;
        });
    const repositories = [
      ...(main ? [{ ...main, folder: WORKTREE_DIRECTORY }] : []),
      ...read_ticket_repositories(sql, ticket_id).map((item) => ({ ...item, folder: item.name })),
    ].map(({ name, folder, repository_url }): TicketCodeRepository => {
      const added = states?.get(name);
      const address = github_repository(repository_url);
      return {
        name,
        folder,
        state: added && 'state' in added ? added.state : 'ready',
        unpushed_files:
          known?.checkouts.find((checkout) => checkout.name === name)?.unpushed_files ?? null,
        pull_requests: address === null ? [] : take((found) => same_repository(found, address)),
      };
    });
    // A Worker can also clone a repository itself. Its pull request belongs to the Ticket too.
    for (const { repository } of [...pull_requests]) {
      const found = take((name) => name === repository);
      if (found.length)
        repositories.push({
          name: repository.split('/').at(-1)!,
          folder: null,
          state: 'ready',
          unpushed_files: null,
          pull_requests: found,
        });
    }
    return {
      repositories,
      addable: addable_repositories(sql, ticket).map(({ name }) => {
        const added = states?.get(name);
        return { name, failure: added && 'failure' in added ? added.failure : null };
      }),
    };
  }
}
function read_known(sql: ReadSql, ticket_id: string): Known | null {
  const saved = read_ticket_code(sql, ticket_id);
  return saved === null ? null : (JSON.parse(saved) as Known);
}

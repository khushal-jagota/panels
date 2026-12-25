/**
 * What the memory learns from: which accounts, which Slack channels and which public links. The
 * switch of an account is its approval in Connections, so nothing here keeps a second copy of it.
 */
import type { Database, ReadSql, TransactionSql } from '../core/database/contracts.ts';
import { PlannerError } from '../core/contracts.ts';
import { is_record } from '../core/records.ts';
import type { ActionAnswer, BuiltInScript } from '../connections/contracts.ts';
import type { ConnectionOperations } from '../connections/service.ts';
import type { ConnectionAccount } from '../shared/connections.ts';
import { has_channels, MEMORY_SERVICES } from './contracts.ts';
import type {
  MemoryAccount,
  MemoryChannel,
  MemoryService,
  MemorySourcesChange,
  MemorySourcesView,
} from './contracts.ts';
import * as data from './data.ts';
import { kind_of, public_link } from './logic/links.ts';
import { read_service, ReadRefused } from './readers/index.ts';
import type { AskService, SourcePage } from './readers/index.ts';
import { list_of, text_of } from './readers/records.ts';

/** The name that Connections approves. */
const MEMORY: BuiltInScript = { built_in: 'memory', name: 'Self-improving staff' };
const is_source = (service: string): service is MemoryService =>
  (MEMORY_SERVICES as readonly string[]).includes(service);
/**
 * With a pasted key, Slack takes no direct request, and the key of an X app does not say who the
 * person is.
 */
const needs_sign_in = ({ service, auth_type }: ConnectionAccount): boolean =>
  (has_channels(service) || service === 'twitter') && auth_type !== 'oauth2';

export interface MemorySourcesRuntime {
  readonly database: Database;
  readonly connections: Pick<ConnectionOperations, 'run' | 'accounts' | 'permissions'>;
  now(): number;
}
export class MemorySources {
  private readonly runtime: MemorySourcesRuntime;
  constructor(runtime: MemorySourcesRuntime) {
    this.runtime = runtime;
  }

  view(): MemorySourcesView {
    const { database, connections } = this.runtime;
    const accounts = connections.accounts.list();
    return database.read((sql) => ({
      accounts: MEMORY_SERVICES.flatMap((service) =>
        accounts
          .filter((account) => account.service === service)
          .map((account) => this.shown(sql, account, service)),
      ),
      links: data.list_links(sql).map((link) => ({ ...link, kind: kind_of(link.url) })),
    }));
  }
  /** The channels of a Slack account that it can read, with the ones that the person chose. */
  async channels(account_id: string): Promise<readonly MemoryChannel[]> {
    const { database } = this.runtime;
    const account = this.account(account_id);
    if (!has_channels(account.service))
      throw new PlannerError('validation', `${account.service_name} has no channels.`);
    const chosen = new Set(database.read((sql) => data.read_source(sql, account_id)).channels);
    const found: MemoryChannel[] = [];
    let cursor = '';
    do {
      const answer = await this.ask(account_id).tool('list_conversations', {
        types: ['public_channel', 'private_channel'],
        excludeArchived: true,
        limit: 200,
        ...(cursor ? { cursor } : {}),
      });
      for (const channel of list_of(answer, 'conversations')) {
        const channel_id = text_of(channel, 'channelId');
        // Slack also lists the public channels that this account is not in.
        if (!is_record(channel) || channel.isMember !== true || !channel_id) continue;
        found.push({
          channel_id,
          name: text_of(channel, 'name') || channel_id,
          private: channel.isPrivate === true,
          chosen: chosen.has(channel_id),
        });
      }
      cursor = text_of(answer, 'nextCursor');
    } while (cursor);
    return found.sort((a, b) => a.name.localeCompare(b.name, 'en'));
  }
  /** The caller already refused every agent. */
  async change(change: MemorySourcesChange): Promise<void> {
    const { database, now } = this.runtime;
    if ('add_link' in change) {
      const url = public_link(change.add_link);
      return database.write((tx) => data.add_link(tx, url, now()));
    }
    if ('remove_link' in change)
      return database.write((tx) => data.remove_link(tx, change.remove_link));
    const account = this.account(change.account_id);
    if ('learns' in change) return await this.learn(account, change.learns);
    if (!has_channels(account.service))
      throw new PlannerError('validation', `${account.service_name} has no channels.`);
    database.write((tx) => this.choose(tx, account, change.channels));
  }
  /**
   * Gives what is new since the last time to `save`, for a service that GBrain cannot read. If
   * `save` fails, the next read gives the same again.
   */
  async read(
    account_id: string,
    save: (pages: readonly SourcePage[]) => Promise<void>,
  ): Promise<void> {
    const { database, now } = this.runtime;
    const account = this.account(account_id);
    const before = database.read((sql) => data.read_source(sql, account_id));
    const { pages, last_read } = await read_service(
      account.service,
      this.ask(account_id),
      before.last_read,
      now(),
    );
    if (pages.length) await save(pages);
    database.write((tx) => {
      // The person can turn it off, or another person can sign in, during a long read.
      if (!this.learns(tx, account_id)) return;
      data.save_source(tx, account_id, { ...data.read_source(tx, account_id), last_read });
    });
  }

  private account(account_id: string): ConnectionAccount {
    const account = this.runtime.connections.accounts.show(account_id);
    if (!is_source(account.service))
      throw new PlannerError('validation', `The memory cannot read ${account.service_name}.`);
    return account;
  }
  private learns(sql: ReadSql, account_id: string): boolean {
    return this.runtime.connections.permissions.built_in_is_approved(sql, account_id, MEMORY);
  }
  private shown(sql: ReadSql, account: ConnectionAccount, service: MemoryService): MemoryAccount {
    const { account_id, service_name, name, state } = account;
    const learns = this.learns(sql, account_id);
    return {
      ...{ account_id, service, service_name, name, state, learns },
      needs_sign_in: needs_sign_in(account),
      channels: has_channels(service) ? data.read_source(sql, account_id).channels.length : null,
    };
  }
  private async learn(account: ConnectionAccount, learns: boolean): Promise<void> {
    const { database, connections } = this.runtime;
    const { account_id } = account;
    if (learns && needs_sign_in(account))
      throw new PlannerError(
        'validation',
        `Sign in to ${account.service_name}. The memory cannot read with a key.`,
      );
    const fresh = database.write((tx) => {
      if (!learns) {
        connections.permissions.take_back_built_in(tx, account_id, MEMORY);
        return false;
      }
      if (this.learns(tx, account_id)) return false;
      const saved = data.read_source(tx, account_id);
      const same_person = saved.person !== null && saved.person === account.name;
      if (!same_person)
        data.save_source(tx, account_id, { person: account.name, channels: [], last_read: null });
      connections.permissions.approve_built_in(tx, account_id, MEMORY, 'reading');
      return !same_person;
    });
    // Somebody invited the bot to each of its channels. A person is in many that they did not choose.
    if (!fresh || account.service !== 'slackbot') return;
    try {
      const found = await this.channels(account_id);
      const all = found.map(({ channel_id }) => channel_id);
      database.write((tx) => this.choose(tx, account, all));
    } catch (error) {
      // The switch is on, and its row asks for the channels.
      console.warn('the channels of the Slack bot could not be read', String(error));
    }
  }
  private choose(tx: TransactionSql, account: ConnectionAccount, chosen: readonly string[]): void {
    const { account_id, name } = account;
    const saved = data.read_source(tx, account_id);
    const channels = [...new Set(chosen)];
    data.save_source(tx, account_id, { ...saved, person: name, channels });
  }
  private ask(account_id: string): AskService {
    const run = async (tool: string | null, input: Record<string, unknown>): Promise<unknown> =>
      result_of(await this.runtime.connections.run(MEMORY, { account: account_id, tool, input }));
    return {
      tool: run,
      direct: async (endpoint, query) => {
        const answer = await run(null, { method: 'GET', endpoint, query });
        return is_record(answer) ? answer.data : null;
      },
    };
  }
}
function result_of(answer: ActionAnswer): unknown {
  if (answer.state === 'done') return answer.result;
  // A script of Regular Staff never waits for a card.
  if (answer.state === 'waiting') throw new Error('The memory cannot wait for a card.');
  const wait = Number(answer.headers['retry-after']);
  throw new ReadRefused(answer.message, answer.status, Number.isFinite(wait) ? wait : null);
}

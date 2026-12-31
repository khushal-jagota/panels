import { Worker } from 'node:worker_threads';
import { PlannerError } from '../../core/contracts.ts';
import type { ConnectionAccount, ToolEffect } from '../../shared/connections.ts';
import { names_of } from '../accounts/data.ts';
import { find_service } from '../catalog/index.ts';
import { optional_text, text } from '../request.ts';

export interface Match {
  tool: string;
  description: string;
  effect: ToolEffect;
  input_schema?: Record<string, unknown>;
}
export interface ServiceMatch {
  service: string;
  name: string;
  tools: Match[];
  more: number;
}
export interface SearchResult extends ServiceMatch {
  accounts: { account_id: string; name: string | null }[];
}
export interface Query {
  id: number;
  query: string | null;
  service: string | null;
  tool: string | null;
  connected: Set<string>;
  active: Set<string>;
}
type Response = { id: number; results: ServiceMatch[] };

export class ToolSearch {
  private worker?: Worker;
  private sequence = 0;
  private pending = new Map<
    number,
    { resolve: (value: ServiceMatch[]) => void; reject: (error: Error) => void }
  >();

  /** Only the index lives in the thread. Each request brings the current account state. */
  async prepare(): Promise<void> {
    await this.ask([], '', null, null);
  }

  private start(): Worker {
    if (this.worker) return this.worker;
    const worker = new Worker(new URL('./worker.ts', import.meta.url), { execArgv: [] });
    this.worker = worker;
    worker.on('message', ({ id, results }: Response) => {
      this.pending.get(id)?.resolve(results);
      this.pending.delete(id);
    });
    worker.on('error', (error) => console.warn('Tool search failed', String(error)));
    worker.on('exit', () => {
      this.worker = undefined;
      for (const request of this.pending.values())
        request.reject(new PlannerError('retry_later', 'Tool search stopped. Try again.'));
      this.pending.clear();
    });
    return worker;
  }
  async stop(): Promise<void> {
    await this.worker?.terminate();
  }

  private async ask(
    accounts: ConnectionAccount[],
    query: string | null,
    named: string | null,
    tool: string | null,
  ) {
    const connected = new Set(accounts.map((a) => a.service));
    const service = named === null ? null : find_service(named, connected);
    const active = new Set(accounts.filter((a) => a.state === 'active').map((a) => a.service));
    const worker = this.start();
    const id = ++this.sequence;
    const results = await new Promise<ServiceMatch[]>((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      worker.postMessage({ id, query, service, tool, connected, active } satisfies Query);
    });
    return results.map((result) => ({
      ...result,
      accounts: accounts
        .filter((a) => a.service === result.service && a.state === 'active')
        .map(({ account_id, name }) => ({ account_id, name })),
    }));
  }
  async search(accounts: ConnectionAccount[], params: Record<string, unknown>) {
    const service = optional_text(params, 'service');
    return { services: await this.ask(accounts, text(params, 'query'), service, null) };
  }
  async tools(
    accounts: ConnectionAccount[],
    named: string,
    only: string | null,
    connected: () => Promise<unknown>,
  ) {
    if (
      accounts.some(
        (a) =>
          a.account_id === named ||
          names_of(a).some((n) => n.toLowerCase() === named.trim().toLowerCase()),
      )
    )
      return connected();
    const [preview] = await this.ask(accounts, null, named, only);
    if (!preview?.tools.length)
      throw new PlannerError('not_found', 'No matching tool in the service catalog.');
    return { account: null, service: preview.service, tools: preview.tools };
  }
}

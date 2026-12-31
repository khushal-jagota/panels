/** Which saved account belongs to a row that was found on a computer. */
import type { HomeExecutorRegistry } from '../executor/registry.ts';
import type { FoundConnectionItem } from './found_contracts.ts';
import { found_mark } from './service_match.ts';

export class FoundMarks {
  /** From the last look, because the computer can be away when the person finishes. */
  private readonly seen = new Map<string, string | null>();
  private readonly executor: Pick<HomeExecutorRegistry, 'ask_discovery'> | null | undefined;
  constructor(executor: Pick<HomeExecutorRegistry, 'ask_discovery'> | null | undefined) {
    this.executor = executor;
  }
  remember(machine_id: string, items: readonly FoundConnectionItem[]): void {
    for (const item of items)
      this.seen.set(`${machine_id}:${item.id}`, found_mark(item, machine_id));
  }
  /** The home can have started again since the look, so it looks one more time. */
  async of(machine_id: string, id: string): Promise<string | null> {
    const key = `${machine_id}:${id}`;
    if (!this.seen.has(key)) {
      const request = { operation: 'list_connections', include_runtime_tools: false } as const;
      const look = await this.executor?.ask_discovery(machine_id, request, 10).catch(() => null);
      this.remember(machine_id, look?.connections ?? []);
    }
    return this.seen.get(key) ?? null;
  }
}

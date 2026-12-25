import type { OutsidePage } from '../../memory/contracts.ts';

/** Asks the service as the memory. A refusal throws. */
export interface AskService {
  tool(name: string, input: Record<string, unknown>): Promise<unknown>;
  direct(endpoint: string, query: Record<string, string>): Promise<unknown>;
}
export interface ReadResult {
  readonly pages: readonly OutsidePage[];
  /** Where the next read starts. */
  readonly last_read: unknown;
}
export type Reader = (ask: AskService, last_read: unknown, now: number) => Promise<ReadResult>;

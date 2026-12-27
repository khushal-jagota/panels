import type { OutsidePage } from '../../memory/contracts.ts';

/** The answer of a service that did not do what it was asked. */
export class ServiceRefused extends Error {
  readonly status: number | null;
  constructor(message: string, status: number | null) {
    super(message);
    this.status = status;
  }
}
/** Asks the service as the memory. A refusal throws. */
export interface AskService {
  tool(name: string, input: Record<string, unknown>): Promise<unknown>;
  direct(endpoint: string, query: Record<string, string>): Promise<unknown>;
}
/** One part of a reading. It is saved before the next one is read. */
export interface ReadPart {
  readonly pages: readonly OutsidePage[];
  /** Where the next reading goes on when this part is saved. */
  readonly last_read: unknown;
}
export type Reader = (
  ask: AskService,
  last_read: unknown,
  now: number,
  time_zone: string,
) => AsyncGenerator<ReadPart>;

/** One page for the memory. The same slug again replaces the page. */
export interface SourcePage {
  readonly slug: string;
  readonly title: string;
  readonly date: string;
  readonly text: string;
}
/** Asks the service as the memory. A refusal throws `ReadRefused`. */
export interface AskService {
  tool(name: string, input: Record<string, unknown>): Promise<unknown>;
  direct(endpoint: string, query: Record<string, string>): Promise<unknown>;
}
export interface ReadResult {
  readonly pages: readonly SourcePage[];
  /** Where the next read starts. */
  readonly last_read: unknown;
}
export type Reader = (ask: AskService, last_read: unknown, now: number) => Promise<ReadResult>;

export class ReadRefused extends Error {
  readonly status: number | null;
  /** Seconds, when the service said how long to wait. */
  readonly retry_after: number | null;
  constructor(message: string, status: number | null, retry_after: number | null) {
    super(message);
    this.status = status;
    this.retry_after = retry_after;
  }
}

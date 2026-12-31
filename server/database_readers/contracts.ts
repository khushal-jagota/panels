import type { ReadInput, ReadName } from './reads.ts';

/** Each lane has one reader and runs one read at a time, so a long search never delays a short list
 * or a conversation that opens. Each reader costs memory, also when it is idle. So the one for the
 * months of Wrapped has a thread only while it reads. */
export type ReadLane = 'short' | 'conversation' | 'long' | 'month';
export interface ReadJob<Name extends ReadName = ReadName> {
  name: Name;
  input: ReadInput<Name>;
}
/** An error object loses its class and its `code` between threads, so they cross beside it. */
export type ReadReply =
  | 'ready'
  | { body: Uint8Array<ArrayBuffer> }
  | { refusal: { code: string; message: string; detail: Record<string, unknown> } }
  | { fault: { error: Error; code?: string } };

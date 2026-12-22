import type { ReadInput, ReadName } from './reads.ts';

/** A long read never takes the place of a short one: each kind has its own reader. */
export type ReadLane = 'short' | 'long';
export interface ReadJob<Name extends ReadName = ReadName> {
  name: Name;
  input: ReadInput<Name>;
}
/** An error object loses its class between threads, so a known refusal crosses as its parts. */
export type ReadReply =
  | 'ready'
  | { body: Uint8Array<ArrayBuffer> }
  | { refusal: { code: string; message: string; detail: Record<string, unknown> } }
  | { fault: unknown };

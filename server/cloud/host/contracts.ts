/** What Regular Staff needs from a company that rents out small Linux computers, called boxes. */
import type { Duplex, Readable } from 'node:stream';

/** `gone`: the seller says that no box has this name. No other answer means that a box is lost. */
export type BoxRefusalKind = 'payment' | 'plan_full' | 'login_ended' | 'gone' | 'busy' | 'other';

/** The message is for a person. */
export class BoxRefusal extends Error {
  readonly kind: BoxRefusalKind;
  /** Only for `busy`, when the seller says how long to wait. */
  readonly retry_after_seconds: number | null;
  constructor(
    kind: BoxRefusalKind,
    message: string,
    retry_after_seconds: number | null = null,
    options?: ErrorOptions,
  ) {
    super(message, options);
    this.name = 'BoxRefusal';
    this.kind = kind;
    this.retry_after_seconds = retry_after_seconds;
  }
}
export interface ScriptResult {
  readonly exit_code: number;
  readonly stdout: string;
  readonly stderr: string;
}
export interface OpenLink {
  readonly stream: Duplex;
  /** In Unix seconds. The seller cuts the stream then, so a second link must be open before it. */
  readonly ends_at: number;
}
/** The boxes of one account at the seller. Each method throws a `BoxRefusal` when it cannot do its work. */
export interface BoxSeller {
  /** Makes the box, or finds the one with this name. */
  make(name: string): Promise<void>;
  /**
   * Runs a `sh` script of at most 10 minutes, or else its exit code is 124. It wakes the box. After a
   * refusal, the script can have run in part.
   */
  run(name: string, script: string): Promise<ScriptResult>;
  /** Puts a file of any size at this absolute path. The file is there only when all of it arrived. */
  write(name: string, path: string, source: Readable): Promise<void>;
  /** Starts the link program now and after each wake. A second call replaces the program. */
  start_link(name: string, program: { command: readonly string[]; port: number }): Promise<void>;
  /** Opens a link to the link program, also beside an open one. It wakes the box. */
  connect(name: string): Promise<OpenLink>;
  /** Succeeds also when the box is already gone. */
  remove(name: string): Promise<void>;
  list(): Promise<string[]>;
  /** The box stays awake while this command runs inside it, and for at most 3 minutes after. */
  readonly stay_awake_command: readonly string[];
}

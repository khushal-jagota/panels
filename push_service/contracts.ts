import type { KeptAnswers } from './kept.ts';

/** What the front and the sender say to each other. Each version accepts the form of the last one. */
export interface AppleRequest {
  token: string;
  topic: string;
  push_type: 'alert' | 'liveactivity';
  expiration: number;
  collapse_id?: string;
  payload: string;
  /** Proofs go to tokens that nobody proved yet, so they stay away from the messages. */
  proof?: true;
  /** Who asked for this proof. The sender keeps a hash for at most one hour if Apple refuses it. */
  networks?: Networks;
}
export interface AppleAnswer {
  /** Zero means that Apple gave no answer. */
  status: number;
  reason: string | null;
  /** The time from which Apple knows that the token is dead, in milliseconds. */
  dead_at: number | null;
}
export interface SenderHealth {
  /** Apple's answer for a token that no phone has, for each topic. */
  apple: Record<string, string>;
  apple_ok: boolean;
  /** Leaves out the faults that one phone can cause. */
  sends_ok: boolean;
}

export interface Database {
  prepare(sql: string): Statement;
  batch(statements: Statement[]): Promise<{ results: unknown[] }[]>;
}
export interface Statement {
  bind(...values: unknown[]): Statement;
  first<Row>(): Promise<Row | null>;
  run(): Promise<unknown>;
}
/** `sender` is a question to the sender that is not a push: its health, or if a proof must wait. */
export type RequestKind = 'all' | 'passes' | 'sender';
export interface Services {
  database: Database;
  /** The secret that makes the proofs. */
  proof_key: string | undefined;
  send(request: AppleRequest): Promise<AppleAnswer>;
  /** Seconds that a proof for these networks must wait. */
  proof_wait(networks: Networks): Promise<number>;
  health(): Promise<HealthState>;
  /** False when one of these networks made too many of these requests in the last minute. */
  permits(requests: RequestKind, networks: Networks): Promise<boolean>;
  kept: KeptAnswers;
  /** Lets work end after its request, because other requests can wait for it. */
  finish(work: Promise<unknown>): void;
}
export interface Networks {
  near: string;
  /** Only for IPv6, where one customer can have many near networks. */
  wide: string | null;
}
export interface HealthState {
  database: boolean;
  sender: boolean;
  apple: boolean;
  sends: boolean;
  pauses: boolean;
  proofs: boolean;
  apple_answers: Record<string, string>;
}

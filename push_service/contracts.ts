/** What the front and the sender say to each other. Each version accepts the form of the last one. */
export interface AppleRequest {
  token: string;
  topic: string;
  push_type: 'alert' | 'liveactivity';
  expiration: number;
  collapse_id?: string;
  payload: string;
  /** Apple accepted a message for this pass before, so a fault now is probably ours. */
  proven: boolean;
}
export interface AppleAnswer {
  /** Zero means that Apple gave no answer. */
  status: number;
  reason: string | null;
  /** The time from which Apple knows that the token is dead, in milliseconds. */
  dead_at: number | null;
}
export interface SendAnswer extends AppleAnswer {
  /** Counts all sends, because no pass is proven at the first launch. */
  sends_ok: boolean;
}
export interface SenderHealth {
  /** Apple's answer for a token that no phone has, for each topic. */
  apple: Record<string, string>;
  apple_ok: boolean;
  /** Counts proven passes only. */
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
export interface Services {
  database: Database;
  send(request: AppleRequest): Promise<SendAnswer>;
  health(): Promise<HealthState>;
  /** False when one of these networks made too many pass requests in the last minute. */
  permits(networks: Networks): Promise<boolean>;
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
  new_passes: boolean;
  apple_answers: Record<string, string>;
}

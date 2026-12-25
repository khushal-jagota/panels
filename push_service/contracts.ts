/** What the front and the sender say to each other. Each version accepts the form of the last one. */
export interface AppleRequest {
  token: string;
  topic: string;
  push_type: 'alert' | 'liveactivity';
  expiration: number;
  collapse_id?: string;
  payload: string;
}
export interface AppleAnswer {
  /** Zero means that Apple gave no answer. */
  status: number;
  reason: string | null;
  /** The time from which Apple knows that the token is dead, in milliseconds. */
  dead_at: number | null;
}
export interface SendAnswer extends AppleAnswer {
  sends_ok: boolean;
}
export interface SenderHealth {
  /** Apple's answer for a token that no phone has, for each topic. */
  apple: Record<string, string>;
  apple_ok: boolean;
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
  sender: {
    send(request: AppleRequest): Promise<SendAnswer>;
    health(topics: string[]): Promise<SenderHealth>;
  };
  /** False when this network address made too many pass requests in the last minute. */
  permits(network_address: string): Promise<boolean>;
}

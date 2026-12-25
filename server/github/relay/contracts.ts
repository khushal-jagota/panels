import type { ChildReference } from '../../executor/wire.generated.ts';

export const GITHUB_RELAY_PATH = '/api/executor/github';
/** Both headers hold base64url JSON, so the bodies travel unchanged. */
export const GITHUB_REQUEST_HEADER = 'x-panels-github-request';
export const GITHUB_ANSWER_HEADER = 'x-panels-github-answer';

/** What an agent sends in place of a login: this, its ID on the machine, a dot and its secret. */
export const CALLER_PREFIX = 'regular-staff:';

export interface RelayRequest {
  /** Null: Regular Staff itself, for a checkout. */
  readonly child: ChildReference | null;
  readonly host: string;
  readonly method: string;
  readonly path: string;
  /** Names and values in turn, as they came. */
  readonly headers: readonly string[];
}
export interface RelayAnswer {
  readonly status: number;
  readonly headers: readonly string[];
}
export function to_header(value: RelayRequest | RelayAnswer): string {
  return Buffer.from(JSON.stringify(value)).toString('base64url');
}
export function from_header(value: string): unknown {
  return JSON.parse(Buffer.from(value, 'base64url').toString('utf8'));
}

/** These belong to one connection, and a login never travels from a machine. */
const LEFT_OUT = new Set([
  'connection',
  'keep-alive',
  'proxy-connection',
  'proxy-authorization',
  'transfer-encoding',
  'upgrade',
  'te',
  'trailer',
  'host',
  'expect',
]);
export function travelling_headers(raw: readonly string[], also: readonly string[] = []): string[] {
  const kept: string[] = [];
  for (let index = 0; index < raw.length; index += 2) {
    const name = raw[index]!.toLowerCase();
    if (!LEFT_OUT.has(name) && !also.includes(name)) kept.push(raw[index]!, raw[index + 1]!);
  }
  return kept;
}

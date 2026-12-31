import type { CommandRunIdentity } from '../../command_runs/contracts.ts';
import { PlannerError } from '../../core/contracts.ts';
import { is_record } from '../../core/records.ts';
import { decode_value } from '../../executor/protocol.ts';
import { decoded, LOGIN_HOSTS } from '../logic/request.ts';
import type { ChildReference } from '../../executor/wire.generated.ts';

export const GITHUB_RELAY_PATH = '/api/executor/github';
/** A cloud computer reads here who the commits of its work are from. */
export const COMMIT_AUTHOR_PATH = '/api/executor/github/commit-author';
export interface CommitAuthor {
  readonly name: string;
  readonly email: string;
}
/** Both headers hold base64url JSON, so the bodies travel unchanged. */
export const GITHUB_REQUEST_HEADER = 'x-regular-staff-github-request';
export const GITHUB_ANSWER_HEADER = 'x-regular-staff-github-answer';

/**
 * What an agent sends in place of a login: this, its ID on the machine, a dot and its secret. After
 * an @ it can name the account that it wants.
 */
export const CALLER_PREFIX = 'regular-staff:';
/** `gh auth token` prints the whole login, so the login itself says what to do. */
const NOT_A_KEY = 'This_is_not_a_GitHub_key._Use_gh_api_in_your_script._';
export const gh_token = (caller: string): string => NOT_A_KEY + CALLER_PREFIX + caller;
export function read_caller(
  login: string,
): { readonly id: string; readonly secret: string; readonly account: string | null } | null {
  const from = login.indexOf(CALLER_PREFIX);
  if (from < 0) return null;
  const [, id, secret, account] =
    /^([^.@]+)\.([^.@]+)(?:@(.+))?$/.exec(login.slice(from + CALLER_PREFIX.length)) ?? [];
  if (!id || !secret) return null;
  try {
    return { id, secret, account: account ? decodeURIComponent(account) : null };
  } catch {
    return null;
  }
}

export interface RelayRequest {
  /** With no child and no command run, it is Regular Staff itself, for a checkout. */
  readonly child: ChildReference | null;
  readonly command_run: CommandRunIdentity | null;
  /** The account that the agent named. */
  readonly account: string | null;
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
const is_text_or_null = (value: unknown): value is string | null =>
  value === null || typeof value === 'string';
/** A machine is another computer, so the home reads each part of what it sent. */
export function read_request(header: string): RelayRequest {
  const wrong = () => new PlannerError('validation', 'This is not a GitHub request.');
  let value: unknown;
  try {
    value = from_header(header);
  } catch {
    throw wrong();
  }
  if (!is_record(value)) throw wrong();
  const { child, command_run, account, host, method, path, headers } = value;
  if (
    typeof host !== 'string' ||
    !LOGIN_HOSTS.has(host) ||
    typeof method !== 'string' ||
    !/^[A-Z]+$/.test(method) ||
    typeof path !== 'string' ||
    !/^\/[\x21-\x7e]*$/.test(path) ||
    !is_text_or_null(account) ||
    !Array.isArray(headers) ||
    headers.length % 2 !== 0 ||
    !headers.every((item) => typeof item === 'string')
  )
    throw wrong();
  if (child !== null && command_run !== null) throw wrong();
  if (
    command_run !== null &&
    !(
      is_record(command_run) &&
      typeof command_run.attempt_id === 'string' &&
      typeof command_run.ticket_id === 'string'
    )
  )
    throw wrong();
  return {
    child: child === null ? null : decode_value(child, 'ChildReference'),
    command_run: command_run as CommandRunIdentity | null,
    account,
    host,
    method,
    path: without_method_query(path),
    headers: without_method_headers(headers),
  };
}
/** Some servers take another method from these, and the check judges only the real one. */
const without_method_headers = (headers: readonly string[]): string[] =>
  headers.filter(
    (_item, index) =>
      !/^x-(?:http-)?method|override/i.test(headers[index % 2 === 0 ? index : index - 1]!),
  );
function without_method_query(path: string): string {
  const at = path.indexOf('?');
  if (at < 0) return path;
  const parts = path.slice(at + 1).split(/[&;]/);
  const kept = parts.filter((part) => !decoded(part).startsWith('_method'));
  if (kept.length === parts.length) return path;
  return path.slice(0, at) + (kept.length ? '?' + kept.join('&') : '');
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

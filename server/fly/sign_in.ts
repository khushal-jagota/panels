/**
 * Fly's sign-in for programs (https://fly.io/auth.md). The person enters a code at Fly, and
 * Regular Staff gets a login of its own that lives one day. It keeps no login here.
 */
import { is_record } from '../core/records.ts';
import { PlannerError } from '../core/contracts.ts';
import { BoxRefusal } from '../cloud/host/contracts.ts';
import { fly_boxes, link_key_seconds } from '../cloud/host/fly/index.ts';

const FLY = 'https://fly.io';
const ANSWER_MILLISECONDS = 30_000;
/** Fly keeps five logins of one sign-in at most. */
const LOGINS_AT_FLY = 5;
const NO_BOXES =
  'Fly.io made the sign-in, but it gave no access to cloud computers. Try again later.';
const NO_LINK_KEYS =
  'Fly.io made the sign-in, but its login cannot open a link to a cloud computer. Nothing is connected.';

/** What Regular Staff saves, as one sealed text. */
interface SavedLogin {
  /** Opens the boxes. */
  readonly boxes_key: string;
  /** Gets the next login. */
  readonly identity: string;
  /** When the person must sign in again, as Fly wrote it. Fly does not say how long this is. */
  readonly identity_ends: unknown;
  /** Newest first. Fly ends a sign-in only when each of its logins is ended. */
  readonly logins: readonly string[];
}
export interface FlySignInAttempt {
  readonly user_code: string;
  readonly sign_in_url: string;
  readonly expires_at: number;
  poll(): Promise<
    | { readonly state: 'waiting' }
    | { readonly state: 'failed'; readonly message?: string }
    | { readonly state: 'approved'; readonly login: string }
  >;
}
export type FlyRenewal =
  | { readonly state: 'renewed'; readonly login: string }
  | { readonly state: 'ended' }
  | { readonly state: 'no_answer' };

/** The key for `fly_boxes`. */
export const boxes_key = (login: string): string => (JSON.parse(login) as SavedLogin).boxes_key;

export class FlySignIn {
  private readonly address: string;
  private readonly boxes_address: string | undefined;
  constructor({ address = FLY, boxes_address }: { address?: string; boxes_address?: string } = {}) {
    this.address = address;
    this.boxes_address = boxes_address;
  }

  /** Fly makes the account during the sign-in if the person has none. */
  async start(email: string): Promise<FlySignInAttempt> {
    const { status, body } = await this.send(
      '/agent/identity',
      JSON.stringify({ type: 'service_auth', login_hint: email }),
      'application/json',
    );
    const claim = is_record(body.claim) ? body.claim : {};
    const { user_code, verification_uri, expires_in, interval } = claim;
    if (
      typeof body.claim_token !== 'string' ||
      typeof user_code !== 'string' ||
      typeof verification_uri !== 'string' ||
      typeof expires_in !== 'number'
    ) {
      if (body.error === 'service_auth_not_enabled')
        throw new PlannerError('validation', 'Fly.io does not take this email address yet.');
      if (status === 400 || status === 422)
        throw new PlannerError('validation', 'Fly.io did not accept this email address.');
      throw new PlannerError('retry_later', 'Fly.io did not start the sign-in. Try again later.');
    }
    const claim_token = body.claim_token;
    let wait = typeof interval === 'number' ? interval * 1000 : 5000;
    let ask_after = 0;
    return {
      user_code,
      sign_in_url: verification_uri,
      expires_at: Math.floor(Date.now() / 1000) + expires_in,
      poll: async () => {
        if (Date.now() < ask_after) return { state: 'waiting' };
        const answer = await this.token({
          grant_type: 'urn:workos:agent-auth:grant-type:claim',
          claim_token,
        });
        ask_after = Date.now() + wait;
        if (answer.ok) {
          const login = saved(answer.body, null);
          if (!login) return { state: 'failed', message: NO_BOXES };
          const link_seconds = await this.link_key_seconds(login);
          console.info(
            `Fly.io sign-in: max_child_ttl ${link_seconds ?? 'unknown'}, ${sign_in_end(login)}`,
          );
          if (link_seconds === 0) {
            await this.end_login(login);
            return { state: 'failed', message: NO_LINK_KEYS };
          }
          return { state: 'approved', login };
        }
        if (answer.error === 'slow_down') ask_after += wait += 5000;
        const ended = ['expired_token', 'invalid_grant', 'invalid_claim_token'];
        return { state: ended.includes(answer.error) ? 'failed' : 'waiting' };
      },
    };
  }
  /** The earlier login goes on working until its day ends. */
  async renew(login: string): Promise<FlyRenewal> {
    const before = JSON.parse(login) as SavedLogin;
    const answer = await this.token({
      grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
      assertion: before.identity,
    });
    if (answer.error === 'invalid_grant') return { state: 'ended' };
    const next = answer.ok ? saved(answer.body, before) : null;
    if (!next) return { state: 'no_answer' };
    console.info(`Fly.io login renewed: ${sign_in_end(next)}`);
    return { state: 'renewed', login: next };
  }
  /** Each link to a box needs a key of its own from this login. Null: Fly did not say. */
  private async link_key_seconds(login: string): Promise<number | null> {
    try {
      return await link_key_seconds((request) => request(boxes_key(login)), this.boxes_address);
    } catch {
      return null;
    }
  }
  /** Null: Fly did not say. */
  async login_works(login: string): Promise<boolean | null> {
    const key = boxes_key(login);
    try {
      await fly_boxes({ use: (request) => request(key), address: this.boxes_address }).list();
      return true;
    } catch (error) {
      if (error instanceof BoxRefusal && error.kind === 'login_ended') return false;
      return null;
    }
  }
  /** False: Fly did not confirm that each login ended. */
  async end_login(login: string): Promise<boolean> {
    const { logins } = JSON.parse(login) as SavedLogin;
    const ended = await Promise.all(
      logins.map(async (token) => (await this.form('/oauth2/revoke', { token })).status === 200),
    );
    return ended.every(Boolean);
  }

  private async token(
    fields: Record<string, string>,
  ): Promise<{ ok: boolean; error: string; body: Record<string, unknown> }> {
    const { status, body } = await this.form('/oauth2/token', fields);
    const error = typeof body.error === 'string' ? body.error : '';
    return { ok: status === 200, error, body };
  }
  private async form(path: string, fields: Record<string, string>) {
    const body = new URLSearchParams(fields).toString();
    return await this.send(path, body, 'application/x-www-form-urlencoded');
  }
  /** Status 0: Fly did not answer. */
  private async send(
    path: string,
    body: string,
    type: string,
  ): Promise<{ status: number; body: Record<string, unknown> }> {
    try {
      const response = await fetch(this.address + path, {
        method: 'POST',
        headers: { 'Content-Type': type },
        body,
        signal: AbortSignal.timeout(ANSWER_MILLISECONDS),
      });
      const answer: unknown = await response.json().catch(() => null);
      return { status: response.status, body: is_record(answer) ? answer : {} };
    } catch {
      return { status: 0, body: {} };
    }
  }
}

/** For the log, so it holds no part of the login. */
const sign_in_end = (login: string): string =>
  `assertion_expires ${JSON.stringify((JSON.parse(login) as SavedLogin).identity_ends)}`;

/** Null if the answer has no key for boxes. */
function saved(body: Record<string, unknown>, before: SavedLogin | null): string | null {
  const { access_token, sprites_token } = body;
  const identity = body.identity_assertion ?? before?.identity;
  if (
    typeof access_token !== 'string' ||
    typeof sprites_token !== 'string' ||
    typeof identity !== 'string'
  )
    return null;
  const identity_ends = body.assertion_expires ?? before?.identity_ends ?? null;
  const logins = [access_token, ...(before?.logins ?? [])].slice(0, LOGINS_AT_FLY);
  return JSON.stringify({
    ...{ boxes_key: sprites_token, identity, identity_ends, logins },
  } satisfies SavedLogin);
}

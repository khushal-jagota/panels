import { createHash, randomBytes, randomUUID } from 'node:crypto';
import type { PrivateTexts, PrivateTextName } from '../../connections/private_texts.ts';
import { PlannerError } from '../../core/contracts.ts';
import type { ReadSql } from '../../core/database/contracts.ts';
import { SIGN_IN_NEEDED_CODE, not_renewed_here } from '../contracts.ts';
import type { OfferedModel } from '../../shared/cloud.ts';
import type {
  AgentSignInMaterial,
  HomeSignInFacts,
  HomeSignInView,
  PageSignIn,
} from '../contracts.ts';
import { AGENT_NAME, NEW_CLIENT, PLAN_SCOPE, SCOPES, USED_UP_CODES } from './configuration.ts';
import { ReturnPage } from './return_page.ts';
import type { OpenAiAddresses } from './configuration.ts';
import { OpenAiRefused, OpenAiRequests } from './requests.ts';
import type { Person, Tokens } from './requests.ts';

interface Saved {
  /** OpenAI knows this home by it, before the first sign-in and after a sign-out. */
  readonly host_id: string;
  readonly account: (Person & { readonly client_id: string }) | null;
  readonly tokens: Tokens | null;
  /** Absent in a sign-in that an older version saved. */
  readonly signed_in_at_ms?: number;
}
interface Attempt {
  readonly state: string;
  readonly nonce: string;
  readonly verifier: string;
  readonly account: Saved['account'];
  used: boolean;
}
const refused = (message: string): PlannerError => new PlannerError('validation', message);
const random = (): string => randomBytes(32).toString('base64url');

/** One lasting ChatGPT sign-in. */
export class ChatGptSignIn implements PageSignIn {
  private readonly storage_key: PrivateTextName;
  private readonly texts: PrivateTexts;
  private readonly now_ms: () => number;
  private readonly addresses: OpenAiAddresses;
  private readonly may_renew: () => boolean;
  private readonly openai: OpenAiRequests;
  private readonly return_page: ReturnPage;
  /** The newest one, also after its end. Null after a sign-out. */
  private attempt: Attempt | null = null;
  private renewing: Promise<Tokens> | null = null;
  constructor(
    texts: PrivateTexts,
    now_ms: () => number,
    addresses: OpenAiAddresses,
    may_renew: () => boolean,
    storage_key: PrivateTextName = 'chatgpt_sign_in',
  ) {
    this.may_renew = may_renew;
    this.storage_key = storage_key;
    this.texts = texts;
    this.now_ms = now_ms;
    this.addresses = addresses;
    this.openai = new OpenAiRequests(addresses, now_ms);
    this.return_page = new ReturnPage(addresses.returns_to, (address) => this.finish(address));
  }
  view(sql?: ReadSql): HomeSignInView {
    const saved = this.read(sql);
    return {
      state: saved?.tokens ? 'signed_in' : saved?.account ? 'ended' : 'none',
      account_label: saved?.account?.email ?? null,
    };
  }
  signed_in_at_ms(sql?: ReadSql): number {
    return this.read(sql)?.signed_in_at_ms ?? 0;
  }
  facts(): HomeSignInFacts {
    return { kind: 'address', company: 'ChatGPT', page: null, pays: 'plan', ends_at: null };
  }
  /** Gives the address that the person opens. */
  start({ another_account }: { another_account: boolean }): string {
    let saved = this.read();
    if (saved === null) {
      saved = { host_id: `urn:uuid:${randomUUID()}`, account: null, tokens: null };
      this.save(saved);
    }
    const account = another_account ? null : saved.account;
    const attempt = {
      state: random(),
      nonce: random(),
      verifier: random(),
      account,
      used: false,
    };
    this.attempt = attempt;
    this.return_page.open();
    const address = new URL(this.addresses.authorize);
    address.search = new URLSearchParams({
      ...(account === null
        ? { client_id: NEW_CLIENT, agent_name_hint: AGENT_NAME }
        : {
            client_id: account.client_id,
            ...(account.email === null ? {} : { login_hint: account.email }),
          }),
      ext_agent_host_id: saved.host_id,
      response_type: 'code',
      redirect_uri: this.addresses.returns_to,
      scope: SCOPES,
      resource: this.addresses.api,
      state: attempt.state,
      nonce: attempt.nonce,
      code_challenge_method: 'S256',
      code_challenge: createHash('sha256').update(attempt.verifier).digest('base64url'),
    }).toString();
    return address.href;
  }
  /** Takes the address where the browser of the person ended. */
  async finish(return_address: string): Promise<HomeSignInView> {
    const { attempt } = this;
    if (attempt === null || attempt.used) throw refused('No sign-in is open. Start it again.');
    if (!URL.canParse(return_address))
      throw refused('Paste the whole address where the browser ended.');
    const given = new URL(return_address).searchParams;
    if (given.get('state') !== attempt.state)
      throw refused('This address is from another sign-in. Use the newest link.');
    attempt.used = true;
    this.return_page.close();
    if (given.has('error')) throw refused('ChatGPT did not allow the sign-in. Start it again.');
    const code = given.get('code');
    const issued = given.get('client_id');
    const client_id = attempt.account?.client_id ?? issued;
    if (!code || !client_id || client_id === NEW_CLIENT || (issued && issued !== client_id))
      throw refused('ChatGPT did not finish the sign-in. Start it again.');
    let person: Person, answer;
    try {
      answer = await this.openai.tokens({
        grant_type: 'authorization_code',
        client_id,
        code,
        code_verifier: attempt.verifier,
        redirect_uri: this.addresses.returns_to,
      });
      person = await this.openai.person(answer.id_token ?? '', client_id, attempt.nonce);
    } catch (error) {
      this.check_newest(attempt);
      console.warn('the ChatGPT sign-in failed', reason(error));
      throw refused('OpenAI did not accept the sign-in. Start it again.');
    }
    // No revoke of the older tokens: at OpenAI it can also end the newer sign-in of the same account.
    this.check_newest(attempt);
    if (attempt.account !== null && attempt.account.subject !== person.subject)
      throw refused('This is another ChatGPT account. Start again and choose another account.');
    if (!answer.scopes.includes(PLAN_SCOPE))
      throw refused('ChatGPT did not allow the use of the plan. Start again and allow it.');
    this.save({
      host_id: this.read()?.host_id ?? `urn:uuid:${randomUUID()}`,
      account: { ...person, client_id },
      tokens: answer.tokens,
      signed_in_at_ms: this.now_ms(),
    });
    return this.view();
  }
  /** A person can sign out or start again while OpenAI answers. */
  private check_newest(attempt: Attempt): void {
    if (this.attempt === attempt) return;
    throw refused(
      this.attempt === null
        ? 'You signed out, so this sign-in does not count.'
        : 'You started a newer sign-in, so only that one counts.',
    );
  }
  async close(): Promise<void> {
    this.return_page.close();
    await this.renewing?.catch(() => {});
  }
  async sign_out(): Promise<void> {
    this.attempt = null;
    this.return_page.close();
    const saved = this.read();
    if (!saved?.tokens || !saved.account) return;
    this.save({ ...saved, tokens: null });
    await this.openai
      .revoke(saved.tokens.refresh_token, saved.account.client_id)
      .catch((error: unknown) =>
        console.warn('OpenAI did not confirm the ChatGPT sign-out', reason(error)),
      );
  }
  async material(): Promise<AgentSignInMaterial> {
    const tokens = await this.current();
    return {
      secret: tokens.access_token,
      ends_in_ms: tokens.ends_at_ms - this.now_ms(),
      renew_in_ms: tokens.renew_at_ms - this.now_ms(),
    };
  }
  async models(): Promise<readonly OfferedModel[]> {
    return this.openai.models((await this.current()).access_token);
  }
  private async current(): Promise<Tokens> {
    const saved = this.read();
    if (!saved?.tokens || !saved.account) throw sign_in_needed();
    const { tokens, account } = saved;
    if (this.now_ms() < tokens.renew_at_ms) return tokens;
    if (!this.may_renew()) {
      if (this.now_ms() < tokens.ends_at_ms) return tokens;
      throw not_renewed_here();
    }
    // Each renewal uses up the last one, so two at the same time would end the sign-in.
    this.renewing ??= this.renew(tokens, account.client_id).finally(() => (this.renewing = null));
    try {
      return await this.renewing;
    } catch (error) {
      if (error instanceof PlannerError) throw error;
      console.warn('the ChatGPT sign-in was not renewed', reason(error));
      if (this.now_ms() < tokens.ends_at_ms) return tokens;
      throw new PlannerError('retry_later', 'OpenAI does not answer now.');
    }
  }
  private async renew(old: Tokens, client_id: string): Promise<Tokens> {
    let next: Tokens | null;
    try {
      const form = { grant_type: 'refresh_token', client_id, refresh_token: old.refresh_token };
      next = (await this.openai.tokens(form)).tokens;
    } catch (error) {
      if (!(error instanceof OpenAiRefused) || !USED_UP_CODES.includes(error.code)) throw error;
      console.warn('the ChatGPT sign-in ended', reason(error));
      next = null;
    }
    const saved = this.read();
    // A person can sign out or sign in again while OpenAI answers.
    if (saved?.tokens?.refresh_token === old.refresh_token) this.save({ ...saved, tokens: next });
    const tokens = this.read()?.tokens;
    if (!tokens) throw sign_in_needed();
    return tokens;
  }
  private read(sql?: ReadSql): Saved | null {
    const text = this.texts.open(this.storage_key, sql);
    return text === null ? null : (JSON.parse(text) as Saved);
  }
  private save(saved: Saved): void {
    this.texts.save(this.storage_key, JSON.stringify(saved));
  }
}
const sign_in_needed = (): PlannerError =>
  new PlannerError(SIGN_IN_NEEDED_CODE, 'Sign in with ChatGPT again at the home.');
/** Never the message of an unknown error, because it can hold a token. */
const reason = (error: unknown): string =>
  error instanceof OpenAiRefused ? error.message : error instanceof Error ? error.name : 'error';

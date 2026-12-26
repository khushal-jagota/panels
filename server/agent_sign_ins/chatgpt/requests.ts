import { createRemoteJWKSet, jwtVerify } from 'jose';
import { is_record } from '../../core/records.ts';
import type { OfferedModel } from '../../shared/cloud.ts';
import { RENEW_BEFORE_END_MS, REQUEST_MS } from './configuration.ts';
import type { OpenAiAddresses } from './configuration.ts';

export interface Tokens {
  readonly access_token: string;
  readonly refresh_token: string;
  readonly ends_at_ms: number;
  readonly renew_at_ms: number;
}
export interface TokenAnswer {
  readonly tokens: Tokens;
  readonly id_token: string | null;
  readonly scopes: readonly string[];
}
export interface Person {
  readonly subject: string;
  readonly email: string | null;
}
/** Holds only the code of OpenAI, because an answer can repeat a token. */
export class OpenAiRefused extends Error {
  readonly code: string;
  constructor(status: number, code: string) {
    super(`OpenAI answered ${status} ${code}`);
    this.code = code;
  }
}

/** The requests to OpenAI, and what their answers mean. It keeps nothing. */
export class OpenAiRequests {
  private readonly addresses: OpenAiAddresses;
  private readonly now_ms: () => number;
  private readonly keys: ReturnType<typeof createRemoteJWKSet>;
  constructor(addresses: OpenAiAddresses, now_ms: () => number) {
    this.addresses = addresses;
    this.now_ms = now_ms;
    this.keys = createRemoteJWKSet(new URL(addresses.keys));
  }
  async tokens(form: Record<string, string>): Promise<TokenAnswer> {
    const asked_at = this.now_ms();
    const answer = await read_answer(
      await this.post(this.addresses.token, { ...form, resource: this.addresses.api }),
    );
    const { access_token, refresh_token, id_token, expires_in, scope } = answer;
    if (
      typeof access_token !== 'string' ||
      typeof refresh_token !== 'string' ||
      typeof expires_in !== 'number'
    )
      throw new Error('OpenAI gave an answer without a lasting sign-in.');
    const ends_at_ms = asked_at + expires_in * 1000;
    const earliest = time_ms(answer.earliest_refresh_at);
    return {
      tokens: {
        access_token,
        refresh_token,
        ends_at_ms,
        renew_at_ms:
          earliest !== null && earliest > asked_at && earliest < ends_at_ms
            ? earliest
            : ends_at_ms - RENEW_BEFORE_END_MS,
      },
      id_token: typeof id_token === 'string' ? id_token : null,
      scopes: typeof scope === 'string' ? scope.split(' ') : [],
    };
  }
  async person(id_token: string, client_id: string, nonce: string): Promise<Person> {
    const { payload } = await jwtVerify(id_token, this.keys, {
      issuer: this.addresses.issuer,
      audience: client_id,
      algorithms: ['RS256'],
      requiredClaims: ['exp', 'sub'],
      currentDate: new Date(this.now_ms()),
      clockTolerance: 60,
    });
    if (payload.nonce !== nonce) throw new Error('The ID token is from another sign-in.');
    return {
      subject: payload.sub!,
      email: typeof payload.email === 'string' ? payload.email : null,
    };
  }
  async revoke(refresh_token: string, client_id: string): Promise<void> {
    await this.post(this.addresses.revoke, {
      token: refresh_token,
      token_type_hint: 'refresh_token',
      client_id,
    });
  }
  /** True if the service itself works now. It uses no sign-in. */
  answers(): Promise<boolean> {
    return fetch(this.addresses.keys, { signal: AbortSignal.timeout(REQUEST_MS) }).then(
      ({ ok }) => ok,
      () => false,
    );
  }
  async models(access_token: string): Promise<readonly OfferedModel[]> {
    const { models } = await read_answer(
      await fetch(`${this.addresses.api}/models`, {
        headers: { Authorization: `Bearer ${access_token}` },
        signal: AbortSignal.timeout(REQUEST_MS),
      }),
    );
    if (!Array.isArray(models)) throw new Error('OpenAI gave no list of models.');
    return models.flatMap((model: unknown) => {
      if (!is_record(model) || model.visibility !== 'list' || typeof model.slug !== 'string')
        return [];
      const levels = Array.isArray(model.supported_reasoning_levels)
        ? model.supported_reasoning_levels
        : [];
      return {
        model_id: model.slug,
        display_name: typeof model.display_name === 'string' ? model.display_name : model.slug,
        reasoning_effort_options: levels.flatMap((level: unknown) =>
          is_record(level) && typeof level.effort === 'string' ? [level.effort] : [],
        ),
        default_reasoning_effort:
          typeof model.default_reasoning_level === 'string' ? model.default_reasoning_level : null,
      };
    });
  }
  private post(address: string, form: Record<string, string>): Promise<Response> {
    return fetch(address, {
      method: 'POST',
      body: new URLSearchParams(form),
      signal: AbortSignal.timeout(REQUEST_MS),
    });
  }
}
async function read_answer(response: Response): Promise<Record<string, unknown>> {
  const body: unknown = await response.json().catch(() => null);
  const answer = is_record(body) ? body : {};
  if (response.ok) return answer;
  const { error } = answer;
  const code = is_record(error) ? error.code : error;
  throw new OpenAiRefused(
    response.status,
    typeof code === 'string' && /^[a-z_]{1,64}$/.test(code) ? code : 'unknown',
  );
}
/** OpenAI names this field in its pages without its form, so seconds and a date text both count. */
function time_ms(value: unknown): number | null {
  const time =
    typeof value === 'number' ? value * 1000 : typeof value === 'string' ? Date.parse(value) : NaN;
  return Number.isFinite(time) ? time : null;
}

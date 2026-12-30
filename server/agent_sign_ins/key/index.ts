import type { PrivateTextName, PrivateTexts } from '../../connections/private_texts.ts';
import { PlannerError } from '../../core/contracts.ts';
import type { ReadSql } from '../../core/database/contracts.ts';
import type { HomeKey } from '../../drivers/core/home_key.ts';
import { KEY_REFUSED_CODE, SIGN_IN_NEEDED_CODE } from '../contracts.ts';
import type { OfferedModel } from '../../shared/cloud.ts';
import type {
  AgentSignInMaterial,
  HomeSignIn,
  HomeSignInFacts,
  HomeSignInView,
} from '../contracts.ts';

/** Shorter than the time that an agent retries a refused key, so a turn goes on with a new key. */
const RENEW_MS = 60_000;
const TEST_AGAIN_MS = 10 * 60_000;
const TEST_TIMEOUT_MS = 10_000;

interface Saved {
  readonly key: string;
  readonly refused: boolean;
  readonly ends_at_ms: number | null;
  readonly models: readonly OfferedModel[];
  /** Absent in a sign-in that an older version saved. */
  readonly signed_in_at_ms?: number;
}
type Tested = Pick<Saved, 'ends_at_ms' | 'models'> | 'refused' | 'no_answer';

/** One lasting key of a person. It knows no agent: the driver says how to test the key. */
export class KeySignIn implements HomeSignIn {
  private readonly name: PrivateTextName;
  private readonly recipe: HomeKey;
  private readonly texts: PrivateTexts;
  private readonly now_ms: () => number;
  private readonly send: typeof fetch;
  private tested_at_ms = -Infinity;
  private testing: Promise<void> | null = null;
  /** Stands for the newest key that a person gave. Null after a sign-out. */
  private newest: symbol | null = null;
  constructor(
    name: PrivateTextName,
    recipe: HomeKey,
    texts: PrivateTexts,
    now_ms: () => number,
    send: typeof fetch,
  ) {
    this.name = name;
    this.recipe = recipe;
    this.texts = texts;
    this.now_ms = now_ms;
    this.send = send;
  }
  view(sql?: ReadSql): HomeSignInView {
    const saved = this.read(sql);
    return {
      state: saved === null ? 'none' : this.is_good(saved) ? 'signed_in' : 'ended',
      account_label: null,
    };
  }
  signed_in_at_ms(sql?: ReadSql): number {
    return this.read(sql)?.signed_in_at_ms ?? 0;
  }
  facts(): HomeSignInFacts {
    const { company, page, pays } = this.recipe;
    const ends_at_ms = this.read()?.ends_at_ms ?? null;
    const ends_at = ends_at_ms === null ? null : Math.floor(ends_at_ms / 1000);
    return { kind: 'key', company, page, pays, ends_at };
  }
  async save_key(text: string): Promise<HomeSignInView> {
    const key = text.trim();
    if (!/^[\x21-\x7e]+$/.test(key)) throw this.not_accepted();
    const given = (this.newest = Symbol());
    const tested = await this.test(key);
    // A person can sign out or give another key while the company answers.
    if (this.newest !== given)
      throw new PlannerError(
        'validation',
        this.newest === null
          ? 'You signed out, so this key does not count.'
          : 'You gave a newer key, so only that one counts.',
      );
    if (tested === 'refused') throw this.not_accepted();
    if (tested === 'no_answer')
      throw new PlannerError(
        'retry_later',
        `${this.recipe.company} did not confirm this key. Check that it is complete, or try again later.`,
      );
    this.tested_at_ms = this.now_ms();
    this.save({ key, refused: false, ...tested, signed_in_at_ms: this.tested_at_ms });
    return this.view();
  }
  async sign_out(): Promise<void> {
    this.newest = null;
    this.texts.remove(this.name);
  }
  async material(): Promise<AgentSignInMaterial> {
    await this.test_again();
    const saved = this.read();
    if (saved === null || !this.is_good(saved))
      throw new PlannerError(
        SIGN_IN_NEEDED_CODE,
        `${this.recipe.company} needs a new key at the home.`,
      );
    return {
      secret: saved.key,
      ends_in_ms: saved.ends_at_ms === null ? null : saved.ends_at_ms - this.now_ms(),
      renew_in_ms: RENEW_MS,
    };
  }
  async models(): Promise<readonly OfferedModel[]> {
    return this.read()?.models ?? [];
  }
  close(): void {}
  /** One test for all that ask. A refused key is not tested again: many wrong tries can block a person. */
  private async test_again(): Promise<void> {
    const saved = this.read();
    if (saved === null || !this.is_good(saved)) return;
    if (this.testing === null && this.now_ms() < this.tested_at_ms + TEST_AGAIN_MS) return;
    this.testing ??= this.test(saved.key)
      .then((tested) => {
        this.tested_at_ms = this.now_ms();
        const now = this.read();
        // A person can save another key, or this one again, while the company answers.
        if (now?.key !== saved.key || now.signed_in_at_ms !== saved.signed_in_at_ms) return;
        if (tested === 'no_answer') return;
        this.save(tested === 'refused' ? { ...saved, refused: true } : { ...saved, ...tested });
      })
      .finally(() => (this.testing = null));
    await this.testing;
  }
  private async test(key: string): Promise<Tested> {
    const { address, key_header, headers, body, works, refused, end_header } = this.recipe.test;
    let response: Response, text: string;
    try {
      response = await this.send(address, {
        // A redirect could carry the key to another company.
        redirect: 'error',
        signal: AbortSignal.timeout(TEST_TIMEOUT_MS),
        headers: {
          ...headers,
          ...(key_header === undefined
            ? { authorization: `Bearer ${key}` }
            : { [key_header]: key }),
          ...(body === undefined ? {} : { 'content-type': 'application/json' }),
        },
        ...(body === undefined ? {} : { method: 'POST', body: JSON.stringify(body(key)) }),
      });
      text = await response.text();
    } catch {
      return 'no_answer';
    }
    const { status } = response;
    if (refused.some((answer) => answer.status === status && text.includes(answer.says ?? '')))
      return 'refused';
    if (!response.ok && !works?.includes(status)) return 'no_answer';
    const end = Date.parse((end_header && response.headers.get(end_header)) || '');
    return {
      ends_at_ms: Number.isNaN(end) ? null : end,
      models: models_of(this.recipe, json(text)),
    };
  }
  private is_good({ refused, ends_at_ms }: Saved): boolean {
    return !refused && (ends_at_ms === null || this.now_ms() < ends_at_ms);
  }
  private not_accepted(): PlannerError {
    return new PlannerError(
      KEY_REFUSED_CODE,
      `${this.recipe.company} did not accept this key. Copy all of it, or make a new one.`,
    );
  }
  private read(sql?: ReadSql): Saved | null {
    const text = this.texts.open(this.name, sql);
    return text === null ? null : (JSON.parse(text) as Saved);
  }
  private save(saved: Saved): void {
    this.texts.save(this.name, JSON.stringify(saved));
  }
}
function models_of({ models }: HomeKey, answer: unknown): readonly OfferedModel[] {
  if (typeof models === 'function') return models(answer);
  return Object.entries(models).map(([model_id, display_name]) => ({
    model_id,
    display_name,
    reasoning_effort_options: [],
    default_reasoning_effort: null,
  }));
}
function json(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

import type { OfferedModel } from '../../agent_sign_ins/contracts.ts';

/** The key that a person makes one time for an agent. The home keeps it for all marked machines. */
export interface HomeKey {
  /** The name of the company in the words for a person. */
  readonly company: string;
  /** Where the person makes the key. */
  readonly page: string;
  /** `plan_first`: the plan of the person, and then pay by use. Null: no page of the company says it. */
  readonly pays: 'plan' | 'plan_first' | 'use' | null;
  /** The agent reads the key from this variable. Absent: its driver gives it in another way. */
  readonly environment_name?: string;
  /** Agents with the same name here use one key, so the person gives it one time. */
  readonly shared_as?: string;
  /** One request that costs nothing. An answer that is not named here says nothing about the key. */
  readonly test: {
    readonly address: string;
    /** Absent: `Authorization: Bearer`. */
    readonly key_header?: string;
    readonly headers?: Readonly<Record<string, string>>;
    /** Present: a POST with this JSON. */
    readonly body?: (key: string) => unknown;
    /** Besides 2xx. */
    readonly works?: readonly number[];
    /** `says`: only if the answer holds this text. */
    readonly refused: readonly { readonly status: number; readonly says?: string }[];
    /** The header that holds the end date of the key. */
    readonly end_header?: string;
  };
  /**
   * Reads the JSON answer of the test. Or, if the company gives no list, some models by ID and name:
   * the home adds those that the agent lists on another machine. The best model is first.
   */
  readonly models:
    ((answer: unknown) => readonly OfferedModel[]) | Readonly<Record<string, string>>;
}

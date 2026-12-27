/** What `panels account list` answers. */
export interface AccountOnMachine {
  readonly machine_id: string;
  readonly machine_name: string;
  /** The words of the cards: `unknown` means that the machine never said. */
  readonly sign_in: 'signed_in' | 'signed_out' | 'unknown' | 'unconfirmed';
  readonly login: string | null;
  /** Why no work can start on this account here, in the words of the screens. */
  readonly refusal: string | null;
  /** Null: this program reports no figures here. */
  readonly usage: {
    readonly observed_at: string | null;
    readonly age_seconds: number | null;
    readonly failure: string | null;
    readonly windows: readonly {
      readonly kind: string;
      readonly model_id: string | null;
      readonly remaining_percent: number;
      /** Null: the limit has not started, or the program names no time. */
      readonly resets_at: string | null;
    }[];
  } | null;
  /** False: the machine is away, or it gave no answer in time. */
  readonly answered: boolean;
}
export interface AccountList {
  readonly accounts: readonly {
    readonly account_id: string;
    readonly program: string;
    readonly name: string;
    readonly is_default: boolean;
    readonly machines: readonly AccountOnMachine[];
  }[];
}

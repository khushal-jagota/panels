/** What `panels account list` answers. */
export interface AccountOnMachine {
  readonly machine_id: string;
  readonly machine_name: string;
  /** Null: the machine never said. */
  readonly signed_in: boolean | null;
  readonly login: string | null;
  readonly plan: string | null;
  readonly windows: readonly {
    readonly label: string;
    readonly remaining_percent: number;
    readonly resets_at: string | null;
  }[];
  readonly observed_at: string | null;
  readonly age_seconds: number | null;
  /** False: the figures come from before this refresh, because the machine gave no answer. */
  readonly answered: boolean;
  readonly failure: string | null;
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

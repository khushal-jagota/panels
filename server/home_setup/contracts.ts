/** The steps of a new home that are saved, in their order. A person continues at one of them. */
export const HOME_SETUP_STEPS = ['agents', 'model', 'look'] as const;
export type HomeSetupStep = (typeof HOME_SETUP_STEPS)[number];
export interface HomeSetup {
  /** Null: the setup is finished, or this home never had one. */
  readonly unfinished_step: HomeSetupStep | null;
}

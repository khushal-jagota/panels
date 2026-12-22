/** The step at which a person continues the setup of a new home. */
export type HomeSetupStep = 'agents';
export interface HomeSetup {
  /** Null: the setup is finished, or this home never had one. */
  readonly unfinished_step: HomeSetupStep | null;
}

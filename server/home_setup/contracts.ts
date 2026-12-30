/** The steps of a new home that are saved, in their order. A person continues at one of them. */
export const HOME_SETUP_STEPS = [
  'agents',
  'model',
  'look',
  'packages',
  'github',
  'bring',
  'task',
] as const;
export type HomeSetupStep = (typeof HOME_SETUP_STEPS)[number];
export interface HomeSetup {
  /** Null: the setup is finished, or this home never had one. */
  readonly unfinished_step: HomeSetupStep | null;
}

/** What The Boss says on a home that just finished its setup, until the first conversation starts. */
export interface FirstTask {
  /** Null: the person gave no task. */
  readonly text: string | null;
  /** 'code': the person gave no task, the Coding package is here, no project has code, and
   * GitHub is not connected. */
  readonly waits_for: 'agent' | 'code' | null;
  /** The agent of The Boss. Only the person changes it. */
  readonly agent: string;
  readonly any_agent_is_ready: boolean;
}

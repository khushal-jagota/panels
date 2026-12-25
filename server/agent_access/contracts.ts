/** What an agent program can do: everything, or a question before it leaves its own folder. */
export type ProgramAccess = 'full' | 'ask_first';
/**
 * What a person can choose. A `skip` program cannot ask, so it leaves out what needs a yes.
 * The last two have no choice.
 */
export type AccessChoice = 'ask' | 'skip' | 'always_full' | 'always_asks';

/** How a driver declares it. Without it, a program has the choice and starts with Ask first. */
export interface DriverAccess {
  readonly choice: AccessChoice;
  readonly starts_with: ProgramAccess;
}
export interface AgentProgramAccess {
  readonly program: string;
  readonly choice: AccessChoice;
  readonly access: ProgramAccess;
}
export interface AgentAccessResponse {
  readonly programs: readonly AgentProgramAccess[];
}

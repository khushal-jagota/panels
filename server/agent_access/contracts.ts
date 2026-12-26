/** What an agent program can do: everything, or a question before it leaves its own folder. */
export type ProgramAccess = 'full' | 'ask_first';
/**
 * What a person can choose. A `skip` program cannot ask, so it leaves out what needs a yes.
 * The last two have no choice.
 */
export type AccessChoice = 'ask' | 'skip' | 'always_full' | 'always_asks';

/** How a driver declares it. Without it, a program has the choice and starts with Ask first. */
export interface DriverAccess {
  /** For Settings, if the program has a longer name than its agents. */
  readonly name?: string;
  readonly choice: AccessChoice;
  readonly starts_with: ProgramAccess;
  /** For Settings: what it does while it has no full access. */
  readonly without_full_access?: string;
}
export interface AgentProgramAccess {
  readonly program: string;
  readonly choice: AccessChoice;
  readonly access: ProgramAccess;
}
/** A computer where the sandbox of the program cannot start, so it asks before each command. */
export interface MissingSandbox {
  readonly computer: string;
  /** Empty: the tools are there, and the system stops them. */
  readonly tools: readonly string[];
  readonly install_command: string | null;
}
export interface AgentProgramSettings extends AgentProgramAccess {
  readonly label: string;
  readonly without_full_access: string | null;
  /** At least one computer has it. */
  readonly installed: boolean;
  /** Its agents that work now. */
  readonly working: number;
  /** They take a change with their next message. If not, they take it now. */
  readonly takes_change: 'now' | 'next_message';
  readonly missing_sandbox: readonly MissingSandbox[];
}
export interface AgentAccessResponse {
  readonly programs: readonly AgentProgramSettings[];
  /**
   * After a change: how many agents of each program work and could not take it now. They take it
   * with their next message.
   */
  readonly waits_for_next_message?: Readonly<Record<string, number>>;
}

/** The agent whose folder holds a page. */
export interface PageWriter {
  readonly kind: 'ticket' | 'manager' | 'chief';
  readonly id: string;
}
/** Null is a writer that nobody knows. */
export type Writers = readonly (PageWriter | null)[];

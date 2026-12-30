/**
 * One mode of an agent program, with the program's own name. `free`: an agent in it can do everything
 * without a yes. `asks`: something can still stop it, a person or the program's own check.
 */
export interface AgentMode {
  readonly id: string;
  readonly label: string;
  /** For Settings: when it asks. */
  readonly detail: string;
  readonly acts: 'free' | 'asks';
  /** On a computer without the sandbox, it asks before almost everything. */
  readonly needs_sandbox?: true;
}
/** How a driver declares its modes. Without it, a program has none, and it can ask. */
export interface DriverAccess {
  /** For Settings, if the program has a longer name than its agents. */
  readonly name?: string;
  /** The modes that a person can choose, or what the program always does. */
  readonly modes: readonly AgentMode[] | Pick<AgentMode, 'detail' | 'acts'>;
  /** The mode of a home where nobody chose. */
  readonly starts_with?: string;
  /** It cannot send a question, so nothing can say yes. Dangerous mode starts it free. */
  readonly cannot_ask?: true;
}
/** What the start of an agent says to its driver. */
export interface StartAccess {
  readonly free: boolean;
  /** Absent: nobody chose, and the program starts as it did before it had a choice here. */
  readonly mode?: string;
}
/** A computer where the sandbox of the program cannot start, so it asks before each command. */
export interface MissingSandbox {
  readonly computer: string;
  /** Empty: the tools are there, and the system stops them. */
  readonly tools: readonly string[];
  readonly install_command: string | null;
}
export interface AgentProgramSettings {
  readonly program: string;
  readonly label: string;
  /** Empty: the program has no modes, and `detail` says what it does. */
  readonly modes: readonly AgentMode[];
  /** Null: no modes, or a mode that this version does not know. */
  readonly mode: string | null;
  readonly detail: string | null;
  /** At least one computer has it. */
  readonly installed: boolean;
  /** Its agents that work now. */
  readonly working: number;
  /** They take a change after they finish what they do now. If not, they take it now. */
  readonly takes_change: 'now' | 'next_message';
  readonly missing_sandbox: readonly MissingSandbox[];
}
export interface AgentAccessResponse {
  readonly programs: readonly AgentProgramSettings[];
  /**
   * After a change: how many agents of each program work and could not take it now. They take it
   * after they finish what they do now.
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

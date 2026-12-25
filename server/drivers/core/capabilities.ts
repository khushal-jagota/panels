export interface BackendCapabilities {
  readonly sessions: {
    readonly providesWorkerRole?: boolean;
    readonly requiresVerifiedResume?: boolean;
    readonly supportsModelSwitchInSession: boolean;
    readonly fixesAccessAtStart?: boolean;
    /** A running child takes a new access through `change_access`. */
    readonly changesAccessWhileRunning?: boolean;
    /** Only `asks_first` in its start keeps this program from full access. */
    readonly startsWithFullAccessUnlessTold?: boolean;
  };
  readonly turns: {
    readonly supportsActiveSteering: boolean;
    readonly requiresCancellationResult?: boolean;
    /** After this time without an answer, the agent takes its own ask as refused. */
    readonly permissionAskLimitSeconds?: number;
    readonly wakesOnBackgroundCompletion: boolean;
  };
}

export const ACP_CHILD_CAPABILITIES: BackendCapabilities = {
  sessions: { supportsModelSwitchInSession: true },
  turns: {
    requiresCancellationResult: true,
    supportsActiveSteering: false,
    wakesOnBackgroundCompletion: false,
  },
};

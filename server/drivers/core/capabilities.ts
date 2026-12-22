export interface BackendCapabilities {
  readonly sessions: {
    readonly providesWorkerRole?: boolean;
    readonly requiresVerifiedResume?: boolean;
    readonly supportsModelSwitchInSession: boolean;
    readonly fixesDangerousModeAtStart?: boolean;
  };
  readonly turns: {
    readonly supportsActiveSteering: boolean;
    readonly requiresCancellationResult?: boolean;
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

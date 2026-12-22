/** Only return fixed text. Provider exceptions can quote the prompt, environment or a file. */
export function failure_reason(error: unknown): string {
  const known: [RegExp, string][] = [
    [/Listener ownership/i, 'Cannot identify the listener'],
    [/no worktree/i, 'Ticket worktree not found'],
    [/EACCES|EPERM|permission denied/i, 'Permission denied'],
    [/ENOENT|not found|no such file/i, 'Required file or executable not found'],
    [/ENOSPC|no space left/i, 'No space left on device'],
    [/ECONNREFUSED/i, 'Connection refused'],
    [/ETIMEDOUT|timeout|timed out/i, 'Operation timed out'],
    [/ECONNRESET|connection closed/i, 'Connection closed'],
    [/SessionContinuityFailed|SessionLoadFailed|resume session/i, 'Session could not resume'],
    [/BackendSpawnFailed/i, 'Backend process did not start'],
    [/PromptWriteRefused|BackendPromptRejected/i, 'Backend refused the request'],
    [/quiescing|shutting down/i, 'Service shutdown in progress'],
    [/child_stop_in_progress/i, 'Stop already in progress'],
    [/incarnation_gone/i, 'Service restarted'],
    [/child_start_failed/i, 'Agent unavailable'],
    [/child_gone|retired/i, 'Agent no longer active'],
    [/no_longer_active/i, 'Turn no longer active'],
  ];
  const text =
    error instanceof Error
      ? error.constructor.name + ' ' + error.message
      : typeof error === 'string'
        ? error
        : '';
  return known.find(([pattern]) => pattern.test(text))?.[1] ?? 'Cause unknown';
}

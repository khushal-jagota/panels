import {
  AgentNotInstalled,
  BackendPromptRejected,
  BackendInitializationTimeout,
  SessionLoadFailed,
  SessionContinuityFailed,
} from '../../../../conversation/backends/contracts.ts';
import { read_safe_backend_failure } from '../../../../conversation/backends/safe_failures.ts';

/** Only return fixed text. Provider exceptions can quote the prompt, environment or a file. */
export function failure_reason(error: unknown): string {
  const text = error instanceof Error ? error.message : typeof error === 'string' ? error : '';
  const safe = read_safe_backend_failure(text);
  if (safe !== null) return safe.sentence;
  if (error instanceof BackendInitializationTimeout) return 'Backend initialization timed out';
  if (error instanceof AgentNotInstalled) return 'Agent not installed on this machine';
  if (error instanceof SessionContinuityFailed) return 'Session continuity check failed';
  if (error instanceof SessionLoadFailed) return 'Session load failed. Cause unknown';
  if (error instanceof BackendPromptRejected) return 'Backend rejected the prompt';
  const known: [RegExp, string][] = [
    [/^Previous Worker cleanup is not proven/, 'Previous Worker cleanup not proven'],
    [/Worker stop deadline expired/, 'Worker stop deadline expired'],
    [/^Ticket worktree unavailable/, 'Ticket worktree unavailable'],
    [/^Workspace unavailable/, 'Workspace unavailable'],
    [/^Workspace registration failed/, 'Workspace registration failed'],
    [/^Ticket workspace changed/, 'Ticket workspace changed during start'],
    [/^Canonical skill bootstrap failed/, 'Skill setup failed'],
    [/^This machine cannot run the .+ backend\./, 'Unsupported backend on this machine'],
    [/^This account is not signed in on this machine/, 'Account not signed in on this machine'],
    [/Listener ownership/i, 'Cannot identify the listener'],
    [/no worktree/i, 'Ticket worktree not found'],
    [/EACCES|EPERM|permission denied/i, 'Permission denied'],
    [/ENOENT|no such file/i, 'Required file or executable not found'],
    [/ENOSPC|no space left/i, 'No space left on device'],
    [/ECONNREFUSED/i, 'Connection refused'],
    [/ETIMEDOUT|timeout|timed out/i, 'Operation timed out'],
    [/ECONNRESET|connection closed/i, 'Connection closed'],
    [/child_start_failed/i, 'Agent unavailable'],
    [/^child_gone$/i, 'Agent no longer active'],
    [/no_longer_active/i, 'Turn no longer active'],
  ];
  return known.find(([pattern]) => pattern.test(text))?.[1] ?? 'Cause unknown';
}

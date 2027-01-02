import { built_in_driver_of } from '../drivers/built_in_manifests.ts';
import { is_subagent_id } from '../agent_identity/subagents.ts';
import type { BackendInstanceId } from '../drivers/core/identity.ts';
import type { BackgroundTaskStartedEventPayload, ToolCallStartedEventPayload } from './events.ts';

/** Claude and Antigravity name a subagent tool, and Codex prefixes a background task's id. */
export function launches_subagent(
  payload: ToolCallStartedEventPayload | BackgroundTaskStartedEventPayload,
  backend_key: BackendInstanceId | null,
): boolean {
  if (
    payload.kind === 'background_task_started' &&
    (payload.tool_call_id || is_subagent_id(payload.task_id))
  )
    return true;
  const rule =
    backend_key === null ? undefined : built_in_driver_of(backend_key)?.recorded_subagent_launches;
  if (rule === undefined) return false;
  if (payload.kind === 'tool_call_started')
    return rule.kind === 'completed_tool' && rule.titles.includes(payload.title);
  return (
    rule.kind === 'background_start' &&
    payload.task_id.startsWith(rule.id_prefix) &&
    payload.task_id.length > rule.id_prefix.length
  );
}

const SHELL_WRAPPER = /^(?:\S*\/)?(?:ba|z)?sh\s+-l?c\s+(['"])([\s\S]*)\1$/;
const COMMAND_SEPARATOR = /&&|\|\||[;|\n]/;

export function sends_regular_staff_message(payload: ToolCallStartedEventPayload): boolean {
  if (payload.tool_kind !== 'execute') return false;
  const command = shell_command(payload).trim();
  const unwrapped = SHELL_WRAPPER.exec(command)?.[2] ?? command;
  return unwrapped
    .split(COMMAND_SEPARATOR)
    .some((part) => /^(?:panels|staff)\s+send-message(?:\s|$)/.test(part.trim()));
}

export function shell_command(payload: ToolCallStartedEventPayload): string {
  if (payload.detail !== null && payload.detail.startsWith('{')) {
    try {
      const input: unknown = JSON.parse(payload.detail);
      const command = (input as { command?: unknown } | null)?.command;
      if (typeof command === 'string') return command;
    } catch {}
  }
  return payload.title.replace(/^Run\s+/, '');
}

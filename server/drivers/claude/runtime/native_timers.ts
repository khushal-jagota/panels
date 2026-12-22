import type { HookCallbackMatcher, HookEvent } from '@anthropic-ai/claude-agent-sdk';
import type { ClaudeSdkMessage } from './query_contracts.ts';

const TIMER_SCHEDULING_TOOLS = ['CronCreate', 'ScheduleWakeup'];

/**
 * A timer fire's started lifecycle frame names the scheduler in wakeup_source and precedes every
 * other frame of that command.
 */
export function timer_turn_reason(message: ClaudeSdkMessage): string | null {
  if (
    message.type !== 'command_lifecycle' ||
    message.state !== 'started' ||
    typeof message.command_uuid !== 'string' ||
    typeof message.wakeup_source !== 'string'
  )
    return null;
  return message.wakeup_source === 'loop_wakeup'
    ? 'A wakeup that the agent scheduled fired'
    : 'A timer that the agent scheduled fired';
}

/**
 * Each turn's Stop hook lists the timers that can still fire; a Stop input without that list says
 * nothing.
 */
export function native_timer_hooks(
  report: (timers_can_fire: boolean) => void,
): Partial<Record<HookEvent, HookCallbackMatcher[]>> {
  return {
    PostToolUse: [
      {
        matcher: TIMER_SCHEDULING_TOOLS.join('|'),
        hooks: [
          async (input) => {
            if ('tool_name' in input && TIMER_SCHEDULING_TOOLS.includes(input.tool_name))
              report(true);
            return {};
          },
        ],
      },
    ],
    Stop: [
      {
        hooks: [
          async (input) => {
            const timers = (input as { session_crons?: unknown }).session_crons;
            if (Array.isArray(timers)) report(timers.length > 0);
            return {};
          },
        ],
      },
    ],
  };
}

import { plain_text, answer_text } from './plain_text.ts';
import { tmpdir } from 'node:os';
import type { AgentDriver } from '../../core/driver.ts';
import {
  backend_io_is_test,
  executable_in_use,
} from '../../../conversation/snapshot/environment.ts';
import { SmallAgentFailed } from '../../../small_agent/contracts.ts';
import { claude_manifest } from '../manifest.ts';
import { is_live_reasoning_effort } from '../models.ts';
import { run_claude_probe_session } from './probe_session.ts';

const TIMEOUT_SECONDS = 60;

export const answer_claude_question: NonNullable<AgentDriver<null>['answer_question']> = async (
  { model, reasoning, instructions, message },
  { children, environment, signal, report_cost },
) => {
  if (backend_io_is_test()) throw new SmallAgentFailed('No real agent answers in a test.');
  if (!is_live_reasoning_effort(reasoning))
    throw new SmallAgentFailed(`Claude has no reasoning “${reasoning}”.`);
  const executable = executable_in_use(claude_manifest.executable, environment);
  if (executable === null)
    throw new SmallAgentFailed('Claude is not installed on the computer of the home.');
  return await run_claude_probe_session(
    executable,
    children,
    { signal, environment },
    {
      timeout_seconds: TIMEOUT_SECONDS,
      timed_out_message: 'The small agent did not answer in time.',
      unavailable: SmallAgentFailed,
      message: plain_text(message),
      options: {
        cwd: tmpdir(),
        model,
        effort: reasoning,
        systemPrompt: instructions,
        // No tools, no settings of the person, no servers and no saved chat.
        tools: [],
        settingSources: [],
        mcpServers: {},
        strictMcpConfig: true,
        persistSession: false,
      },
      async read(cli) {
        for await (const said of cli) {
          if (said.type !== 'result') continue;
          report_cost?.(said.total_cost_usd);
          if (said.subtype === 'success' && !said.is_error) return answer_text(said.result);
          throw new SmallAgentFailed(
            said.subtype === 'success' ? said.result : 'The small agent stopped with an error.',
          );
        }
        throw new SmallAgentFailed('The small agent ended without an answer.');
      },
    },
  );
};

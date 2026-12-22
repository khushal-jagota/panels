/**
 * What a command run's ending means for its stage. Pure. Machine code reports facts: how the run
 * ended, its exit status and its output. This rule turns them into one of four results.
 *
 * - Passed: exit 0. The output becomes the stage's proposal. A command with no output passes too,
 *   and an output too large to carry passes with its first part. The first names the run record,
 *   and the second names the file that keeps the whole output.
 * - Failed: the command ran and said no, ran past its time limit, or could not run at all, such as
 *   when its folder could not be prepared. The stage stops. When the command ran, `ends` holds the
 *   last lines of its log, or of its output when the log is empty.
 * - Interrupted: the command lost its process, or nothing proves that it did not run. A stage that
 *   is safe to rerun resumes under the core's recovery rule. Any other stage fails, so nothing
 *   acts twice.
 * - Not started: proof says that no process ran the command. The step is due again.
 *
 * Panels stops a run only after its attempt moved on, so a stop that reaches a running attempt
 * is a fail too.
 */
import {
  last_lines,
  MAX_COMMAND_OUTPUT_FILE_BYTES,
  type CommandRunEnded,
} from '../../../command_runs/contracts.ts';
import type { CommandStageDeclaration } from '../../../worker_types/contracts.ts';

export type CommandResult =
  | { readonly kind: 'passed'; readonly body: string }
  | {
      readonly kind: 'failed' | 'interrupted' | 'not_started';
      readonly reason: string;
      readonly ends?: string | undefined;
    };

/** The served links to the files of a run record. */
export interface RunRecordLinks {
  /** Its metadata. */
  readonly record: string;
  /** Standard output, whole up to a size limit. */
  readonly output: string;
  /** Standard error. */
  readonly log: string;
}
type Result = Pick<
  CommandRunEnded,
  'ending' | 'exit_status' | 'output' | 'output_too_large' | 'log_tail' | 'detail'
>;

/** How the command's own words ended, and the file that holds all of them. */
function command_ends(result: Result, links: RunRecordLinks): string | undefined {
  if (result.log_tail) return `Its log ends:\n${result.log_tail}\nLog: ${links.log}`;
  // A cut output lost its end, so its last lines say nothing.
  const output = result.output_too_large ? null : last_lines(result.output ?? '');
  return output === null ? undefined : `Its output ends:\n${output}\nOutput: ${links.output}`;
}

export function judge_command_run(
  result: Result,
  command: CommandStageDeclaration,
  links: RunRecordLinks,
): CommandResult {
  switch (result.ending) {
    case 'stopped':
      return { kind: 'failed', reason: 'the command was stopped' };
    case 'not_started':
      return { kind: 'not_started', reason: result.detail ?? 'the command did not start' };
    case 'failed':
      return { kind: 'failed', reason: result.detail ?? 'the command could not run' };
    case 'timed_out':
      return {
        kind: 'failed',
        reason: `the command ran past its time limit of ${command.time_limit_seconds} seconds`,
        ends: command_ends(result, links),
      };
    case 'interrupted': {
      const reason = result.detail
        ? `the command was interrupted: ${result.detail}`
        : 'the command was interrupted';
      return command.safe_to_rerun ? { kind: 'interrupted', reason } : { kind: 'failed', reason };
    }
    case 'exited':
      if (result.exit_status !== 0)
        return {
          kind: 'failed',
          reason: `the command exited with status ${result.exit_status}`,
          ends: command_ends(result, links),
        };
      if (result.output_too_large) {
        const head = result.output?.trimEnd();
        return {
          kind: 'passed',
          body: `${head ? `${head}\n\n` : ''}*The output was cut here. The run record keeps the rest, up to ${MAX_COMMAND_OUTPUT_FILE_BYTES / 1024 / 1024} MB: ${links.output}*\n`,
        };
      }
      if (!result.output?.trim())
        return {
          kind: 'passed',
          body: `The command exited 0 with no output. Run record: ${links.record}\n`,
        };
      return { kind: 'passed', body: result.output };
  }
}

export function run_record_links(ticket_id: string, run_record: string): RunRecordLinks {
  const folder = `/files/tickets/${ticket_id}/artifacts/${run_record}`;
  return {
    record: `${folder}/run.json`,
    output: `${folder}/output.md`,
    log: `${folder}/log.txt`,
  };
}

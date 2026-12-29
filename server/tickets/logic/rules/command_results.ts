/**
 * What a command run's ending means for its stage. Pure. Machine code reports facts: how the run
 * ended, its exit status and its output. This rule turns them into one of five results.
 *
 * - Passed: exit 0. The output becomes the stage's proposal. A command with no output passes too,
 *   and an output too large to carry passes with its first part. The first names the run record,
 *   and the second names the file that keeps the whole output.
 * - Failed: the command ran and said no, or ran past its time limit. The stage does what it sets for
 *   a fail. `ends` holds the last lines of its log, or of its output when the log is empty.
 * - Broken: the command could not run at all, such as when its folder could not be prepared, or it
 *   was stopped or cut off. A repair of the work cannot help, so the stage stops.
 * - Interrupted: the command lost its process, or nothing proves that it did not run. A stage that
 *   is safe to rerun resumes under the core's recovery rule. Any other stage stops, so nothing
 *   acts twice.
 * - Not started: proof says that no process ran the command. The step is due again.
 *
 * Regular Staff stops a run only after its attempt moved on, so a stop that reaches a running attempt
 * is broken too.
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
      readonly kind: 'failed' | 'broken' | 'interrupted' | 'not_started';
      readonly reason: string;
      readonly ends?: CommandEnds | undefined;
    };
/** How the command's own words ended, and the file that holds all of them. */
export interface CommandEnds {
  readonly lines?: string;
  readonly file: 'Log' | 'Output';
  readonly link: string;
}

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

function command_ends(result: Result, links: RunRecordLinks): CommandEnds | undefined {
  if (result.log_tail) return { lines: result.log_tail, file: 'Log', link: links.log };
  // A cut output lost its end, so its last lines say nothing.
  const output = result.output_too_large ? null : last_lines(result.output ?? '');
  return output === null ? undefined : { lines: output, file: 'Output', link: links.output };
}
type NotPassed = Exclude<CommandResult, { kind: 'passed' }>;
/** For the supervisor. The path ends the text, so an agent copies it whole. */
export function reason_text({ reason, ends }: NotPassed, links: RunRecordLinks): string {
  // Machine code's detail can end in its own period.
  const why = `${reason.replace(/\.+$/, '')}.`;
  if (!ends) return `${why} Run record: ${links.record}`;
  const last = ends.lines ? `Its ${ends.file.toLowerCase()} ends:\n${ends.lines}\n` : '';
  return `${why} ${last}${ends.file}: ${ends.link}`;
}
/** What the failed stage keeps, as Markdown. */
export function failed_stage_text({ reason, ends }: NotPassed, links: RunRecordLinks): string {
  const why = `${reason.charAt(0).toUpperCase()}${reason.slice(1).replace(/\.+$/, '')}.`;
  // The lines can hold a fence of their own.
  const ticks = Math.max(2, ...(ends?.lines?.match(/`+/g) ?? []).map((run) => run.length)) + 1;
  const fence = '`'.repeat(ticks);
  return [
    why,
    ...(ends?.lines
      ? [`Its ${ends.file.toLowerCase()} ends:`, `${fence}\n${ends.lines}\n${fence}`]
      : []),
    ends ? `[${ends.file}](${ends.link})` : `[Run record](${links.record})`,
  ].join('\n\n');
}

export function judge_command_run(
  result: Result,
  command: CommandStageDeclaration,
  links: RunRecordLinks,
): CommandResult {
  switch (result.ending) {
    case 'stopped':
      return { kind: 'broken', reason: 'the command was stopped' };
    case 'not_started':
      return { kind: 'not_started', reason: result.detail ?? 'the command did not start' };
    case 'failed':
      return { kind: 'broken', reason: result.detail ?? 'the command could not run' };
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
      return command.safe_to_rerun ? { kind: 'interrupted', reason } : { kind: 'broken', reason };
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

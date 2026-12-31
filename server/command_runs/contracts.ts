/**
 * A command run: one shell command that machine code runs for a Ticket's step attempt. The home
 * sends the run through the machine's mailbox, and machine code reports how it ended through its
 * ordered outbox. Machine code reports facts. The home's one receiver decides what they mean.
 */
import { stripVTControlCharacters } from 'node:util';
import type { TransactionSql } from '../core/database/contracts.ts';
import type {
  CommandRunCredentialRead,
  CommandRunCredentialValue,
  CommandRunEnded,
  CommandRunRequest,
  CommandRunStopRequest,
} from '../executor/wire.generated.ts';

export type {
  CommandRunCredentialRead,
  CommandRunCredentialValue,
  CommandRunEnded,
  CommandRunRequest,
  CommandRunStopRequest,
};

/** Each run leaves one folder here, under the Ticket's `artifacts/`. */
export const COMMAND_RUNS_DIRECTORY = 'command-runs';
/** The command finds its context file through this variable. */
export const COMMAND_CONTEXT_ENVIRONMENT = 'REGULAR_STAFF_COMMAND_CONTEXT';
/**
 * The read that `staff credential read` sends to its machine's gateway. Only a running command's
 * read of this path goes on to the home, and nothing else from a command does.
 */
export const COMMAND_RUN_CREDENTIAL_READ_PATH = '/api/command-runs/credential';
/** The result carries standard output up to this many bytes of JSON text. */
export const MAX_COMMAND_OUTPUT_BYTES = 256 * 1024;
/** The run record keeps standard output up to this size on disk. */
export const MAX_COMMAND_OUTPUT_FILE_BYTES = 16 * 1024 * 1024;
/** The run record keeps the last part of standard error, up to this size. */
export const COMMAND_LOG_TAIL_BYTES = 1024 * 1024;
/** A fail's reason shows this many of the last lines that the command wrote, up to this size. */
const LAST_LINES = 8;
const LAST_LINES_CHARACTERS = 800;
/**
 * The last lines of a command's log or output, for a fail's reason, without terminal color codes.
 * Null when it wrote nothing.
 */
export function last_lines(text: string): string | null {
  const lines = stripVTControlCharacters(text)
    .split(/\r?\n/)
    .map((line) => line.trimEnd())
    .filter((line) => line !== '');
  const last = lines.slice(-LAST_LINES).join('\n');
  if (last.length <= LAST_LINES_CHARACTERS) return last || null;
  return `…${last.slice(-LAST_LINES_CHARACTERS).toWellFormed()}`;
}
export const COMMAND_RUN_STREAM_PREFIX = 'command-run-';
/** The outbox orders each run's result on its own stream, apart from every conversation. */
export function command_run_stream(attempt_id: string): string {
  return COMMAND_RUN_STREAM_PREFIX + attempt_id;
}
/** The served path of a run record, relative to the Ticket's `artifacts/`. */
export function command_run_record_path(attempt_id: string): string {
  return `${COMMAND_RUNS_DIRECTORY}/${attempt_id}`;
}
/** The home could not send a run to its machine. The machine has not run anything. */
export class CommandRunRefused extends Error {
  readonly reason: 'machine_unknown' | 'update_machine_code';
  constructor(reason: CommandRunRefused['reason'], message: string) {
    super(message);
    this.name = 'CommandRunRefused';
    this.reason = reason;
  }
}
/**
 * The home hands each run's result here once, by attempt id, inside the transaction that records
 * it, so the receiver's writes commit with the receipt. "Command stages in the core" supplies it.
 */
export type CommandRunReceiver = (tx: TransactionSql, result: CommandRunEnded) => void;
/** Who a `staff` call from a running command is. It is never an agent. */
export interface CommandRunIdentity {
  readonly ticket_id: string;
  readonly attempt_id: string;
}

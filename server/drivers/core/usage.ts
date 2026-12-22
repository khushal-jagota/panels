/**
 * The usage worker cannot receive functions, so a driver names a parser module, which the worker
 * imports.
 */
import type { UsageRecord } from '../../conversation/usage/usageTranscripts.ts';

export interface TranscriptUsageSource {
  readonly kind: 'lines' | 'files';
  readonly home_directories: readonly string[];
  readonly parser_module: string;
}
export interface LineTranscriptParser<State> {
  readonly kind: 'lines';
  initial_state(): State;
  revive_state(raw: unknown): State | undefined;
  might_carry_usage(line: string): boolean;
  parse_line(line: string, state: State): readonly UsageRecord[];
}
export interface ListedTranscriptFile {
  readonly path: string;
  readonly fingerprint: string;
  readonly mtimeMs: number;
}
export interface FileTranscriptRead<State> {
  readonly records: readonly UsageRecord[];
  readonly state: State;
}
export interface FileTranscriptParser<State> {
  readonly kind: 'files';
  list_files(root: string, since_ms: number): Promise<readonly ListedTranscriptFile[]>;
  read_file(path: string): Promise<FileTranscriptRead<State>>;
  revive_state(raw: unknown): State | undefined;
  finish(files: readonly FileTranscriptRead<State>[]): readonly (readonly UsageRecord[])[];
}

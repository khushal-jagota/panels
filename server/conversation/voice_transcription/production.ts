import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ChildProcesses, signal_child } from '../../lifecycle/owned_processes.ts';
import type { SilenceTrimResult, VoiceTranscriptionAdapters } from './contracts.ts';
import { FFMPEG_PATH, SILENCE_TRIM_FILTER, SILENCE_TRIM_TIMEOUT_SECONDS } from './configuration.ts';
import { silence_trim_result } from './logic.ts';
import { require_production_voice_io } from './io.ts';
import { post_voice_http } from './http.ts';
/** With `-loglevel level+info`, ffmpeg starts each line with its source and its level. */
const FFMPEG_ERROR_LINE = /^(?:\[[^\]]* @ [^\]]*\] )*\[(?:error|fatal|panic)\]/;
const FFMPEG_DURATION_LINE = /^\[info\] {3}Duration: (\d+):(\d\d):(\d\d(?:\.\d+)?)/;

export async function trim_surrounding_silence(
  audio: Uint8Array,
  options: { signal?: AbortSignal } = {},
): Promise<SilenceTrimResult> {
  options.signal?.throwIfAborted();
  require_production_voice_io();
  return run_silence_trim(audio, options);
}

/** The step without the production guard, so that tests can run the real ffmpeg on made files. */
export async function run_silence_trim(
  audio: Uint8Array,
  options: { signal?: AbortSignal; timeout_ms?: number } = {},
): Promise<SilenceTrimResult> {
  // ffmpeg needs a file that it can seek in: a long iPhone recording has its index at the end.
  const folder = await mkdtemp(join(tmpdir(), 'panels-voice-'));
  try {
    const input = join(folder, 'recording');
    await writeFile(input, audio, { mode: 0o600, signal: options.signal });
    return await trim_file(input, options);
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
}

async function trim_file(
  input: string,
  options: { signal?: AbortSignal; timeout_ms?: number },
): Promise<SilenceTrimResult> {
  options.signal?.throwIfAborted();
  const children = new ChildProcesses();
  const child = children.spawn(
    FFMPEG_PATH,
    [
      '-hide_banner',
      '-nostdin',
      '-nostats',
      '-loglevel',
      'level+info',
      '-i',
      input,
      '-af',
      SILENCE_TRIM_FILTER,
      '-c:a',
      'libopus',
      '-f',
      'ogg',
      'pipe:1',
    ],
    { stdio: ['ignore', 'pipe', 'pipe'], detached: true },
  );
  const chunks: Buffer[] = [];
  let failed = false;
  const kill_group = () => {
    try {
      signal_child(child, 'SIGKILL');
    } catch (error) {
      if (
        !(error instanceof Error && 'code' in error && error.code === 'ESRCH') &&
        child.exitCode === null &&
        child.signalCode === null
      )
        signal_child(child, 'SIGKILL', false);
    }
  };
  const stop = () => {
    child.stdout!.destroy();
    child.stderr!.destroy();
    kill_group();
  };
  const exited = new Promise<number | null>((resolve) => {
    child.once('error', (error) => {
      console.warn('voice transcription: ffmpeg silence trim failed', error);
      failed = true;
      if (child.pid === undefined) {
        resolve(-1);
      } else stop();
    });
    child.once('exit', (code) => {
      resolve(code);
    });
  });
  let read_error = false;
  let seconds: number | undefined;
  let line_start = '';
  const read_line = (line: string) => {
    if (FFMPEG_ERROR_LINE.test(line)) read_error = true;
    const duration = seconds === undefined ? FFMPEG_DURATION_LINE.exec(line) : null;
    if (duration)
      seconds = Number(duration[1]) * 3600 + Number(duration[2]) * 60 + Number(duration[3]);
  };
  const output_ended = new Promise<void>((resolve) => {
    child.stdout!.once('end', resolve);
    child.stdout!.once('close', resolve);
    child.stdout!.once('error', (error) => {
      console.warn('voice transcription: ffmpeg output failed', error);
      failed = true;
      resolve();
    });
  });
  const abort = () => stop();
  options.signal?.addEventListener('abort', abort, { once: true });
  if (options.signal?.aborted) stop();
  const timer = setTimeout(
    () => {
      console.warn('voice transcription: ffmpeg silence trim timed out');
      failed = true;
      stop();
    },
    options.timeout_ms ?? SILENCE_TRIM_TIMEOUT_SECONDS * 1000,
  );
  const errors_ended = new Promise<void>((resolve) => {
    child.stderr!.once('end', resolve);
    child.stderr!.once('close', resolve);
    child.stderr!.once('error', () => resolve());
  });
  try {
    child.stdout!.on('data', (chunk: Buffer) => {
      chunks.push(chunk);
    });
    child.stderr!.setEncoding('utf8').on('data', (text: string) => {
      const lines = (line_start + text).split(/\r?\n/);
      // A tag in the file can make a very long line. The start of a line is all that matters.
      line_start = lines.pop()!.slice(0, 1024);
      lines.forEach(read_line);
    });
    const code = await exited;
    // A reaped leader's numeric process group is no longer ours to signal, even when a descendant
    // keeps an inherited pipe.
    if (code !== 0) stop();
    await Promise.all([output_ended, errors_ended]);
    options.signal?.throwIfAborted();
    read_line(line_start);
    // A null code is a kill by a signal, such as the time limit or a full machine.
    const result = silence_trim_result(
      failed || code === null
        ? null
        : { exit_code: code, read_error, contents: Buffer.concat(chunks) },
    );
    return { ...result, ...(seconds === undefined ? {} : { seconds }) };
  } finally {
    clearTimeout(timer);
    options.signal?.removeEventListener('abort', abort);
    stop();
    await exited;
    child.stdout!.destroy();
    child.stderr!.destroy();
    children.seal();
    await children.settled();
  }
}
export const production_voice_transcription_adapters: VoiceTranscriptionAdapters = {
  trim_surrounding_silence,
  http_post: post_voice_http,
};

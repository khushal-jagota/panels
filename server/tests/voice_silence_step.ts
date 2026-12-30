import { execFileSync } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, vi } from 'vitest';
import { transcribe_conversation_audio } from '../conversation/voice_transcription/index.ts';
import type { VoiceTranscriptionRequest } from '../conversation/voice_transcription/index.ts';
import { run_silence_trim } from '../conversation/voice_transcription/production.ts';

// The real ffmpeg step on small made files. ffmpeg writes the MP4 index at the end unless it is
// told to move it to the front, as Apple's writer does for a long recording. The voice route test
// in `attachment_upload_intake.test.ts` runs this.
let folder: string;
const files: Record<string, Buffer> = {};

function make_files() {
  const make = (name: string, source: string, seconds: string, ...options: string[]) => {
    const path = join(folder, name);
    execFileSync('/usr/bin/ffmpeg', [
      '-loglevel',
      'error',
      '-f',
      'lavfi',
      '-i',
      source,
      '-t',
      seconds,
      '-c:a',
      'aac',
      ...options,
      '-f',
      'mp4',
      path,
    ]);
    files[name] = readFileSync(path);
  };
  make('front', 'sine=frequency=440', '8', '-movflags', '+faststart');
  make('end', 'sine=frequency=440', '8');
  make('silence', 'anullsrc=r=44100:cl=mono', '8');
  // Long enough that ffmpeg is still at work when the cancel comes.
  make('long', 'sine=frequency=440', '240');
  files.broken = files.end!.subarray(0, files.end!.length / 2);
  files.partial = files.front!.subarray(0, files.front!.length / 2);
}

async function transcribe(audio: Buffer, provider_text: string, timeout_ms = 60_000) {
  const requests: VoiceTranscriptionRequest[] = [];
  const answer = await transcribe_conversation_audio(
    audio,
    {
      base_url: 'https://voice.invalid/v1',
      model: 'model',
      api_key: 'synthetic-key',
      media_type: 'audio/mp4',
    },
    {
      trim_surrounding_silence: (bytes, options) =>
        run_silence_trim(bytes, { ...options, timeout_ms }),
      async http_post(request) {
        requests.push(request);
        return { status_code: 200, json: () => ({ text: provider_text }) };
      },
    },
  );
  return { answer, requests };
}

export async function prove_silence_step(): Promise<void> {
  const saved_tmpdir = process.env.TMPDIR;
  folder = mkdtempSync(join(tmpdir(), 'voice-test-'));
  try {
    make_files();
    // The step makes its temporary folders here, so the test can see that none stays.
    process.env.TMPDIR = folder;
    await prove_answers();
  } finally {
    if (saved_tmpdir === undefined) delete process.env.TMPDIR;
    else process.env.TMPDIR = saved_tmpdir;
    rmSync(folder, { recursive: true, force: true });
  }
}

/** The sizes of the recordings that the step holds in its temporary folders now. */
function step_files(): number[] {
  return readdirSync(folder)
    .filter((name) => name.startsWith('panels-voice-'))
    .flatMap((name) => readdirSync(join(folder, name)).map((file) => join(folder, name, file)))
    .map((path) => statSync(path).size);
}

async function prove_answers(): Promise<void> {
  for (const [name, outcome] of [
    ['front', 'trimmed'],
    ['end', 'trimmed'],
    ['partial', 'trimmed'],
    ['silence', 'silent'],
    ['broken', 'unreadable'],
  ])
    expect((await run_silence_trim(files[name!]!, { timeout_ms: 60_000 })).outcome, name).toBe(
      outcome,
    );

  const controller = new AbortController();
  const step = run_silence_trim(files.end!, { signal: controller.signal });
  controller.abort(new Error('cancelled'));
  await expect(step).rejects.toThrow();

  // A cancel while ffmpeg reads the file.
  const running = new AbortController();
  const cancelled = run_silence_trim(files.long!, { signal: running.signal, timeout_ms: 60_000 });
  const outcome = cancelled.then(
    (result) => result.outcome,
    (error: unknown) => error,
  );
  await vi.waitFor(() => expect(step_files()).toEqual([files.long!.length]), { interval: 2 });
  await new Promise((resolve) => setTimeout(resolve, 50));
  running.abort(new Error('cancelled during the step'));
  expect(await outcome).toBe(running.signal.reason);

  // After the time limit, the recording goes on as the iPhone file that it is.
  const slow = await transcribe(files.end!, 'Words.', 1);
  expect(slow.answer).toBe('Words.');
  expect(slow.requests[0]!.file).toEqual({
    filename: 'audio.m4a',
    media_type: 'audio/mp4',
    contents: files.end,
  });

  // Each empty or unreadable answer logs its reason without the words.
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  try {
    expect((await transcribe(files.silence!, 'unused')).requests).toEqual([]);
    await expect(transcribe(files.broken!, 'unused')).rejects.toThrow(
      'The recording could not be read.',
    );
    expect((await transcribe(files.end!, ' Thank you. ')).answer).toBe('');
    expect((await transcribe(files.end!, '')).answer).toBe('');
    const lines = warn.mock.calls
      .map((call) => String(call[0]))
      .filter((line) => line.startsWith('voice transcription: no words'));
    expect(lines.map((line) => /reason=(\w+)/.exec(line)?.[1])).toEqual([
      'silence_step',
      'read_error',
      'phrase_filter',
      'empty_text',
    ]);
    expect(lines[0]).toMatch(new RegExp(`bytes=${files.silence!.length} seconds=8`));
    expect(lines.join()).not.toMatch(/thank/i);
  } finally {
    warn.mockRestore();
  }

  expect(readdirSync(folder).filter((name) => name.startsWith('panels-voice-'))).toEqual([]);
}

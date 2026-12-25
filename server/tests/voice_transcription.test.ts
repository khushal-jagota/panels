import { execFileSync } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, expect, test, vi } from 'vitest';
import { transcribe_conversation_audio } from '../conversation/voice_transcription/index.ts';
import type { VoiceTranscriptionRequest } from '../conversation/voice_transcription/index.ts';
import { run_silence_trim } from '../conversation/voice_transcription/production.ts';

// The real ffmpeg step on small made files. ffmpeg writes the MP4 index at the end unless it is
// told to move it to the front, as Apple's writer does for a long recording.
let folder: string;
const saved_tmpdir = process.env.TMPDIR;
const files: Record<string, Buffer> = {};

beforeAll(() => {
  folder = mkdtempSync(join(tmpdir(), 'voice-test-'));
  const make = (name: string, source: string, ...options: string[]) => {
    const path = join(folder, name);
    execFileSync('/usr/bin/ffmpeg', [
      '-loglevel',
      'error',
      '-f',
      'lavfi',
      '-i',
      source,
      '-t',
      '8',
      '-c:a',
      'aac',
      ...options,
      '-f',
      'mp4',
      path,
    ]);
    files[name] = readFileSync(path);
  };
  make('front', 'sine=frequency=440', '-movflags', '+faststart');
  make('end', 'sine=frequency=440');
  make('silence', 'anullsrc=r=44100:cl=mono');
  files.broken = files.end!.subarray(0, files.end!.length / 2);
  files.partial = files.front!.subarray(0, files.front!.length / 2);
  // The step makes its temporary folders here, so the test can see that none stays.
  process.env.TMPDIR = folder;
});
afterAll(() => {
  if (saved_tmpdir === undefined) delete process.env.TMPDIR;
  else process.env.TMPDIR = saved_tmpdir;
  rmSync(folder, { recursive: true, force: true });
});
const leftovers = () => readdirSync(folder).filter((name) => name.startsWith('panels-voice-'));

async function transcribe(audio: Buffer, provider_text: string, timeout_ms?: number) {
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

// One case, to stay inside the server test limit. It covers each answer of the real step.
test('the silence step and its answers, on small made files', async () => {
  for (const [name, outcome] of [
    ['front', 'trimmed'],
    ['end', 'trimmed'],
    ['partial', 'trimmed'],
    ['silence', 'silent'],
    ['broken', 'unreadable'],
  ])
    expect((await run_silence_trim(files[name!]!)).outcome, name).toBe(outcome);

  const controller = new AbortController();
  const step = run_silence_trim(files.end!, { signal: controller.signal });
  controller.abort(new Error('cancelled'));
  await expect(step).rejects.toThrow();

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
    const lines = warn.mock.calls.map((call) => String(call[0]));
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
});

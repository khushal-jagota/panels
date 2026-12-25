import { EFFECTIVELY_SILENT_BYTES, WHISPER_HALLUCINATION_PHRASES } from './configuration.ts';
import type { SilenceTrimResult } from './contracts.ts';
const SURROUNDING_PUNCTUATION = new Set(Array.from(' \t\n\r.,!?…"\'“”‘’-—'));
export function without_whisper_hallucination(transcript: string): string {
  const stripped = transcript.trim();
  const characters = Array.from(stripped);
  let start = 0;
  let end = characters.length;
  while (start < end && SURROUNDING_PUNCTUATION.has(characters[start]!)) start += 1;
  while (end > start && SURROUNDING_PUNCTUATION.has(characters[end - 1]!)) end -= 1;
  const comparable = characters.slice(start, end).join('').toLowerCase();
  return !comparable || WHISPER_HALLUCINATION_PHRASES.has(comparable) ? '' : stripped;
}
/** A null result means that the step did not finish, which says nothing about the recording. */
export function silence_trim_result(
  result: { exit_code: number; read_error: boolean; contents: Uint8Array } | null,
): SilenceTrimResult {
  if (result === null) return { outcome: 'original' };
  const read_error = result.read_error || result.exit_code !== 0;
  if (result.contents.length < EFFECTIVELY_SILENT_BYTES)
    return { outcome: read_error ? 'unreadable' : 'silent' };
  return { outcome: 'trimmed', audio: result.contents };
}
const FILENAMES: Readonly<Record<string, string>> = {
  'audio/webm': 'audio.webm',
  'audio/mp4': 'audio.m4a',
  'audio/ogg': 'audio.ogg',
  'audio/wav': 'audio.wav',
};
export function original_voice_file(audio: Uint8Array, media_type: string) {
  const type = media_type.split(';', 1)[0]!.trim().toLowerCase();
  return { filename: FILENAMES[type] ?? 'audio.webm', contents: audio, media_type: type };
}

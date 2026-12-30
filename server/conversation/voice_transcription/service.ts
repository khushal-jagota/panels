import type { VoiceTranscriptionAdapters, VoiceTranscriptionConfiguration } from './contracts.ts';
import {
  VoiceTranscriptionFailed,
  VoiceTranscriptionTransportError,
  VoiceTranscriptionUnconfigured,
  VoiceTranscriptionUnreadable,
} from './contracts.ts';
import { original_voice_file, without_whisper_hallucination } from './logic.ts';
import { production_voice_transcription_adapters } from './production.ts';
export { without_whisper_hallucination } from './logic.ts';
export async function transcribe_conversation_audio(
  audio: Uint8Array,
  configuration: VoiceTranscriptionConfiguration,
  adapters: VoiceTranscriptionAdapters = production_voice_transcription_adapters,
): Promise<string> {
  configuration.signal?.throwIfAborted();
  if (configuration.api_key === null)
    throw new VoiceTranscriptionUnconfigured(
      'voice needs a key. Add a key with the name "Voice transcription" in Settings, Connections',
    );
  const trim = await adapters.trim_surrounding_silence(audio, {
    signal: configuration.signal,
  });
  configuration.signal?.throwIfAborted();
  // Sizes and reasons only: never the words or the sound.
  const log_no_words = (reason: 'silence_step' | 'phrase_filter' | 'empty_text' | 'read_error') =>
    console.warn(
      `voice transcription: no words, reason=${reason} bytes=${audio.byteLength} ` +
        `seconds=${trim.seconds ?? 'unknown'}`,
    );
  if (trim.outcome === 'silent') {
    log_no_words('silence_step');
    return '';
  }
  if (trim.outcome === 'unreadable') {
    log_no_words('read_error');
    throw new VoiceTranscriptionUnreadable('The recording could not be read.');
  }
  let response;
  try {
    response = await adapters.http_post({
      url: configuration.base_url.replace(/\/+$/, '') + '/audio/transcriptions',
      headers: { Authorization: `Bearer ${configuration.api_key}` },
      file:
        trim.outcome === 'trimmed'
          ? { filename: 'audio.ogg', contents: trim.audio, media_type: 'audio/ogg' }
          : original_voice_file(audio, configuration.media_type),
      data: { model: configuration.model, response_format: 'json' },
      signal: configuration.signal,
    });
  } catch (error) {
    configuration.signal?.throwIfAborted();
    if (!(error instanceof VoiceTranscriptionTransportError)) throw error;
    throw new VoiceTranscriptionFailed('the transcription provider could not be reached', {
      cause: error,
    });
  }
  configuration.signal?.throwIfAborted();
  if (response.status_code < 200 || response.status_code >= 300)
    throw new VoiceTranscriptionFailed(
      `the transcription provider answered ${response.status_code}`,
    );
  let body: unknown;
  try {
    body = await response.json();
  } catch (error) {
    configuration.signal?.throwIfAborted();
    if (!(error instanceof SyntaxError)) throw error;
    throw new VoiceTranscriptionFailed(
      'the transcription provider answered something that is not JSON',
      { cause: error },
    );
  }
  configuration.signal?.throwIfAborted();
  const text =
    body !== null && typeof body === 'object' && !Array.isArray(body)
      ? (body as Record<string, unknown>).text
      : undefined;
  if (typeof text !== 'string')
    throw new VoiceTranscriptionFailed("the transcription provider's answer carries no transcript");
  const words = without_whisper_hallucination(text);
  if (!words) log_no_words(text.trim() ? 'phrase_filter' : 'empty_text');
  return words;
}
export const transcribe_voice = transcribe_conversation_audio;

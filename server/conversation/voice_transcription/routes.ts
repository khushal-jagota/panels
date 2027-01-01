import { valid_base64 } from '../../core/base64.ts';
import type { FastifyPluginAsync } from 'fastify';
import type { AreaServices } from '../../core/authority/register.ts';
import { body_fields } from '../http/intake.ts';
import { HttpError } from '../../core/http/errors.ts';
import {
  transcribe_conversation_audio,
  VoiceTranscriptionUnconfigured,
  VoiceTranscriptionFailed,
  VoiceTranscriptionUnreadable,
} from './index.ts';
import type { VoiceTranscriptionAdapters } from './index.ts';
import { voice_key } from './key.ts';
import { VOICE_ANSWER_LIMIT_SECONDS } from './configuration.ts';
import type { ConversationHttpWriteScope } from '../http/writes.ts';
export function createVoiceRoutes(options: {
  adapters?: VoiceTranscriptionAdapters;
  signal?: AbortSignal;
  writes: ConversationHttpWriteScope;
}): FastifyPluginAsync<AreaServices> {
  return async (app, services) => {
    app.get('/voice-transcriptions', async (_request, reply) => {
      reply.header('cache-control', 'no-store');
      return { configured: voice_key(services.saved_keys, services.config) !== null };
    });
    app.post('/voice-transcriptions', async (request, reply) => {
      const time_ended = AbortSignal.timeout(VOICE_ANSWER_LIMIT_SECONDS * 1000);
      return options.writes.run(async () => {
        const fields = body_fields(request.body);
        const audio = fields.text('audio');
        const media_type = fields.text('media_type', false, false) ?? 'audio/webm';
        fields.extras(['audio', 'media_type']);
        fields.finish();
        if (
          !['audio/webm', 'audio/mp4', 'audio/ogg', 'audio/wav'].includes(
            media_type.split(';', 1)[0].trim().toLowerCase(),
          )
        )
          throw new HttpError(422, `unsupported voice media type ${media_type}`);
        const maximum = 25 * 1024 * 1024;
        if (audio!.length > 4 * Math.ceil(maximum / 3))
          throw new HttpError(422, 'a voice clip is too large');
        if (!valid_base64(audio!)) throw new HttpError(422, "a piece's data is not base64");
        const bytes = Buffer.from(audio!, 'base64');
        if (bytes.length > maximum) throw new HttpError(422, 'a voice clip is too large');
        const controller = new AbortController();
        const abort = () => controller.abort(new Error('Voice request cancelled'));
        const closed = () => {
          if (!reply.raw.writableFinished) abort();
        };
        request.raw.once('aborted', abort);
        reply.raw.once('close', closed);
        const signal = AbortSignal.any([
          controller.signal,
          time_ended,
          ...(options.signal ? [options.signal] : []),
        ]);
        try {
          return {
            transcript: await transcribe_conversation_audio(
              bytes,
              {
                base_url: services.config.voice_transcription_base_url,
                model: services.config.voice_transcription_model,
                api_key: voice_key(services.saved_keys, services.config),
                media_type,
                signal,
              },
              options.adapters,
            ),
          };
        } catch (error) {
          if (error === time_ended.reason)
            throw new HttpError(504, 'The transcription took too long. Try again.');
          if (error instanceof VoiceTranscriptionUnconfigured)
            // 503 also means "try again soon". Without a key, a second try cannot work.
            throw new HttpError(501, error.message);
          // Both apps keep the recording and offer Retry for a 400. The web app drops Retry for 422.
          if (error instanceof VoiceTranscriptionUnreadable)
            throw new HttpError(400, error.message);
          if (error instanceof VoiceTranscriptionFailed) throw new HttpError(502, error.message);
          throw error;
        } finally {
          request.raw.off('aborted', abort);
          reply.raw.off('close', closed);
        }
      });
    });
  };
}

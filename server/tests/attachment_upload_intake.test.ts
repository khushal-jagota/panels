import { OWNER } from '../core/contracts.ts';
/** A successful transfer cannot prove cleanup when shutdown interrupts a waiting stream. */
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { expect, test } from 'vitest';
import { createApp } from '../app.ts';
import { loadConfig } from '../core/config.ts';
import type { Database } from '../core/database/contracts.ts';
import { ServerLifecycleError } from '../lifecycle/contracts.ts';
import { AttachmentUploadService } from '../conversation/attachment_uploads/service.ts';
import { createAttachmentUploadRoutes } from '../conversation/attachment_uploads/routes.ts';
import { move_voice_key, voice_key } from '../conversation/voice_transcription/key.ts';
import { createVoiceRoutes } from '../conversation/voice_transcription/routes.ts';
import { ConversationHttpWriteScope } from '../conversation/http/writes.ts';
import { fixture, fixture_path } from './ticket_fixture.ts';
import { saved_keys_at } from '../testing/saved_keys.ts';

// Reuse the ordinary app and Ticket fixture. No listener, host, or media process is needed.
import { prove_silence_step } from './voice_silence_step.ts';

test('shutdown waits for upload settlement and a disconnect records Python interruption text', async () => {
  const original = fixture();
  const controller = new AbortController();
  let failed!: () => void;
  const failure_committed = new Promise<void>((resolve) => {
    failed = resolve;
  });
  let progressed!: () => void;
  const progress_committed = new Promise<void>((resolve) => {
    progressed = resolve;
  });
  let scheduled = false;
  const database: Database = {
    read: (work) => original.read(work),
    write(work, options) {
      const result = original.write(work, options);
      const progress = original.read((sql) =>
        sql.get<{ received_bytes: number; state: string }>(
          'SELECT received_bytes,state FROM conversation_video_uploads LIMIT 1',
        ),
      );
      if (progress?.state === 'failed') failed();
      if (!scheduled && progress !== undefined && progress.received_bytes >= 8) {
        scheduled = true;
        queueMicrotask(progressed);
      }
      return result;
    },
    close() {},
  };
  const service = new AttachmentUploadService(database, fixture_path(original), {
    now: () => 100,
    signal: controller.signal,
    disk_free_bytes: () => 1024,
    probe_video: async () => {
      throw new Error('An incomplete transfer must not reach the video probe');
    },
    limits: {
      max_file_bytes: 32,
      unsent_budget_bytes: 32,
      free_space_floor_bytes: 0,
      transfer_chunk_bytes: 4,
      progress_record_bytes: 8,
    },
  });
  const reserved = service.reserve(OWNER, {
    destination: { kind: 'chief', id: 'chief', expected_conversation_id: null },
    filename: 'synthetic.mp4',
    byte_count: 12,
  });
  const config = loadConfig(undefined, {
    REGULAR_STAFF_TEST_MODE: '1',
    REGULAR_STAFF_DB_PATH: fixture_path(original),
  });
  const voice_calls: unknown[] = [];
  // Each test database is a file in one shared folder, so its saved keys get their own.
  const saved_keys = saved_keys_at(database, `${config.db_path}.home/db.sqlite`);
  let voice_readable = true;
  const app = await createApp(config, {
    database,
    saved_keys,
    areas: [
      {
        prefix: '/api/conversation',
        routes: createVoiceRoutes({
          writes: new ConversationHttpWriteScope(),
          adapters: {
            trim_surrounding_silence: async () => ({
              outcome: voice_readable ? ('original' as const) : ('unreadable' as const),
            }),
            http_post: async (request) => {
              voice_calls.push(request);
              return { status_code: 200, json: () => ({ text: 'Recorded words.' }) };
            },
          },
        }),
      },
      {
        prefix: '/api/conversation/attachment-uploads',
        routes: createAttachmentUploadRoutes(service, null),
      },
    ],
  });
  let sent = false;
  const stream = new Readable({
    read() {
      if (!sent) {
        sent = true;
        this.push(Buffer.from('partpart'));
      }
      // The source intentionally waits forever for its next chunk and never sends EOF.
    },
  });
  try {
    // The existing reservation leaves only 20 bytes for unsent files.
    const full = await app.inject({
      method: 'POST',
      url: '/api/conversation/attachment-uploads',
      payload: { destination: reserved.destination, filename: 'lake.png', byte_count: 21 },
    });
    expect(full.statusCode).toBe(507);
    const message = 'Attachment storage is full. Remove this attachment to continue.';
    expect(full.json()).toMatchObject({ detail: message, error: { message } });

    // Voice needs no core. An absent key must reach its ordinary unconfigured answer.
    const setup = async () =>
      (await app.inject({ method: 'GET', url: '/api/conversation/voice-transcriptions' })).json();
    expect(await setup()).toEqual({ configured: false });
    const voice = await app.inject({
      method: 'POST',
      url: '/api/conversation/voice-transcriptions',
      payload: { audio: 'aGVsbG8=', media_type: 'audio/webm' },
    });
    expect(voice.statusCode).toBe(501);
    expect(voice.json()).toEqual({
      detail:
        'voice needs a key. Add a key with the name "Voice transcription" in Settings, Connections',
    });
    expect(voice_calls).toEqual([]);
    // The key of the old setting becomes a saved key one time.
    config.voice_transcription_api_key = 'synthetic-voice-key';
    move_voice_key(saved_keys, config);
    config.voice_transcription_api_key = 'an-old-setting';
    move_voice_key(saved_keys, config);
    expect(await setup()).toEqual({ configured: true });
    const transcribed = await app.inject({
      method: 'POST',
      url: '/api/conversation/voice-transcriptions',
      payload: { audio: 'aGVsbG8=', media_type: 'audio/webm;codecs=opus' },
    });
    expect(transcribed.statusCode).toBe(200);
    expect(transcribed.json()).toEqual({ transcript: 'Recorded words.' });
    expect(voice_calls).toMatchObject([
      {
        headers: { Authorization: 'Bearer synthetic-voice-key' },
        file: { contents: Buffer.from('hello'), media_type: 'audio/webm' },
      },
    ]);
    voice_readable = false;
    const unreadable = await app.inject({
      method: 'POST',
      url: '/api/conversation/voice-transcriptions',
      payload: { audio: 'aGVsbG8=', media_type: 'audio/mp4' },
    });
    // The apps offer Retry for this status.
    expect(unreadable.statusCode).toBe(400);
    expect(unreadable.json()).toEqual({ detail: 'The recording could not be read.' });
    expect(voice_calls).toHaveLength(1);
    // The real silence step behind that route. It is here to stay inside the server test limit.
    await prove_silence_step();
    expect(voice_key(saved_keys, config)).toBe('synthetic-voice-key');
    // After the User removes it, the old setting does not come back.
    saved_keys.set('Voice transcription', null);
    move_voice_key(saved_keys, config);
    expect(voice_key(saved_keys, config)).toBeNull();
    const removed = await app.inject({
      method: 'POST',
      url: '/api/conversation/voice-transcriptions',
      payload: { audio: 'aGVsbG8=', media_type: 'audio/webm' },
    });
    expect(removed.statusCode).toBe(501);
    expect(removed.json()).toEqual(voice.json());
    expect(
      original.read((sql) =>
        sql.get<{ count: number }>('SELECT count(*) AS count FROM conversations'),
      )?.count,
    ).toBe(0);
    const response = app
      .inject({
        method: 'PUT',
        url: `/api/conversation/attachment-uploads/${reserved.upload_id}/bytes`,
        headers: { 'content-type': 'application/octet-stream', 'transfer-encoding': 'chunked' },
        payload: stream,
      })
      .then(
        (value) => ({ response: value }),
        (error: unknown) => ({ error }),
      );
    await progress_committed;
    const unfinished = await service.drain({ deadline: performance.now() / 1000 + 0.01 }).then(
      () => null,
      (error: unknown) => error,
    );
    expect(unfinished).toBeInstanceOf(ServerLifecycleError);
    expect(unfinished).toHaveProperty(
      'message',
      'Attachment transfers remain unfinished at the shutdown deadline.',
    );
    expect(service.status(reserved.upload_id)).toMatchObject({
      state: 'transferring',
      received_bytes: 8,
      error: null,
    });
    expect(existsSync(join(service.root, reserved.upload_id))).toBe(true);
    // Graceful shutdown retains the transfer. Client disconnect performs cleanup.
    stream.destroy(new Error('aborted'));
    const disconnected = await response;
    expect('error' in disconnected && disconnected.error).toBeInstanceOf(Error);
    await failure_committed;
    await service.drain({ deadline: performance.now() / 1000 + 1 });
    expect(service.status(reserved.upload_id)).toMatchObject({
      state: 'failed',
      received_bytes: 8,
      error: 'Upload interrupted.',
    });
    expect(existsSync(join(service.root, reserved.upload_id))).toBe(false);
  } finally {
    stream.destroy();
    controller.abort();
    await service.drain({ deadline: performance.now() / 1000 + 1 });
    await app.close();
  }
}, 60_000);

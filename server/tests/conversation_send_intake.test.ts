import { Readable } from 'node:stream';
import { expect, test } from 'vitest';
import { createApp } from '../app.ts';
import { loadConfig, MAX_CONVERSATION_SEND_REQUEST_BYTES } from '../core/config.ts';
import { fixture, fixture_path } from './ticket_fixture.ts';

test('send intake rejects declared and streamed overflow before parsing or dispatch', async () => {
  const database = fixture();
  let dispatched = 0;
  const app = await createApp(
    loadConfig(undefined, {
      REGULAR_STAFF_TEST_MODE: '1',
      REGULAR_STAFF_DB_PATH: fixture_path(database),
    }),
    {
      database,
      areas: [
        {
          prefix: '/api/conversation',
          routes: async (scope) => {
            for (const route of [
              '/conversations/intake/send',
              '/conversations/intake/user-input-answers',
            ])
              scope.post(route, async () => {
                dispatched += 1;
                return { ok: true };
              });
          },
        },
      ],
    },
  );
  try {
    for (const url of [
      '/api/conversation/conversations/intake/send',
      '/api/conversation/conversations/intake/user-input-answers',
    ]) {
      const declared = await app.inject({
        method: 'POST',
        url,
        payload: 'not JSON',
        headers: {
          'content-type': 'application/json',
          'content-length': String(MAX_CONVERSATION_SEND_REQUEST_BYTES + 1),
        },
      });
      expect(declared.statusCode).toBe(413);
      expect(declared.json()).toEqual({ detail: 'a conversation send request is too large' });
      const streamed = await app.inject({
        method: 'POST',
        url,
        headers: { 'content-type': 'application/json', 'transfer-encoding': 'chunked' },
        payload: Readable.from([
          Buffer.from('{"text":"'),
          Buffer.alloc(MAX_CONVERSATION_SEND_REQUEST_BYTES, 0x61),
          Buffer.from('"}'),
        ]),
      });
      expect(streamed.statusCode).toBe(413);
      expect(streamed.json()).toEqual(declared.json());
      expect(dispatched).toBe(0);
    }
  } finally {
    await app.close();
  }
});

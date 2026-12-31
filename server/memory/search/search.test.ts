import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { expect, test } from 'vitest';
import { SEARCH_SERVICES, type SearchService } from '../contracts.ts';
import { MemorySearch } from './search.ts';

const SEARCHES: Record<SearchService, readonly string[]> = {
  voyage: ['/v1/embeddings', '/v1/rerank', '/v1/multimodalembeddings'],
  openai: ['/v1/embeddings'],
  google: [
    '/v1beta/models/gemini-embedding-001:embedContent',
    '/v1beta/models/gemini-embedding-001:batchEmbedContents',
  ],
  openrouter: ['/v1/embeddings'],
};
const OTHERS = [
  '/v1/chat/completions',
  '/v1/responses',
  '/v1/models',
  '/v1/audio/transcriptions',
  '/v1/embeddings/../chat/completions',
  '/v1beta/models/gemini-3.5-flash:generateContent',
  '/v1beta/models/gemini-3.5-flash:generateContent?a=:embedContent',
];

// Risk: the key of the person pays for something other than search, or GBrain gets the key.
// Risk: a key that is wrong, or stops working later, shows nowhere.
test('only a search goes to each service with its key, and a refused key is seen', async () => {
  const seen: string[] = [];
  let answer = { status: 200, text: '{}' };
  const stand_in = createServer((request, response) => {
    const given = request.headers['x-goog-api-key'] ?? request.headers.authorization;
    seen.push(`${request.url} ${String(given)}`);
    response.writeHead(answer.status).end(answer.text);
  });
  await new Promise<void>((resolve) => stand_in.listen(0, '127.0.0.1', resolve));
  const { port } = stand_in.address() as AddressInfo;
  const search = new MemorySearch({
    refused_changed: () => {},
    address_of: (service) => `http://127.0.0.1:${port}/${service}`,
  });
  try {
    for (const service of Object.keys(SEARCH_SERVICES) as SearchService[]) {
      const google = service === 'google';
      const header = google ? 'x-goog-api-key' : 'authorization';
      const written = (key: string) => (google ? key : `Bearer ${key}`);
      const settings = { service, key: 'real' };
      const open = await search.start(settings);
      expect(open.key).not.toContain('real');
      const { origin } = new URL(open.address);
      const ask = async (path: string, key = open.key) =>
        (
          await fetch(origin + path, {
            method: 'POST',
            headers: { [header]: written(key) },
            body: '{}',
          })
        ).status;
      answer = { status: 200, text: '{}' };
      seen.length = 0;
      for (const path of SEARCHES[service]) expect(await ask(path)).toBe(200);
      for (const path of OTHERS) expect(await ask(path)).toBe(404);
      expect(await ask(SEARCHES[service][0]!, 'false')).toBe(403);
      expect(seen).toEqual(
        SEARCHES[service].map((path) => `/${service}${path} ${written('real')}`),
      );

      answer = google
        ? { status: 400, text: '{"reason":"API_KEY_INVALID"}' }
        : { status: 401, text: '{}' };
      await expect(search.check(settings)).rejects.toMatchObject({ code: 'search_key_refused' });
      expect(search.refused).toBe(false);
      await ask(SEARCHES[service][0]!);
      expect(search.refused).toBe(true);
      answer = { status: 503, text: '' };
      await expect(search.check(settings)).rejects.toMatchObject({ code: 'search_service_away' });
      answer = { status: 429, text: '{"code":"insufficient_quota"}' };
      await expect(search.check(settings)).rejects.toMatchObject({ code: 'search_key_refused' });
      answer = { status: 429, text: '{}' };
      await search.check(settings);
      expect(search.refused).toBe(false);
    }
  } finally {
    await search.stop();
    stand_in.closeAllConnections();
    stand_in.close();
  }
});

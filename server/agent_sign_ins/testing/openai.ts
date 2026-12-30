/** A stand-in for the sign-in service of OpenAI. Each token is invented. */
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { text } from 'node:stream/consumers';
import type { AddressInfo } from 'node:net';
import { SignJWT, exportJWK, generateKeyPair } from 'jose';
import type { OpenAiAddresses } from '../chatgpt/configuration.ts';

export const TOKEN_SECONDS = 3600;
export async function open_test_openai(now_ms: () => number) {
  const { privateKey, publicKey } = await generateKeyPair('RS256');
  /** When each access token ends. */
  const ends = new Map<string, number>();
  const state = {
    /** Each value that must stay secret. */
    secrets: [] as string[],
    renewals: 0,
    /** Set: the answer to the next requests for a token. */
    refusal: null as { status: number; error: string } | null,
    /** Each answer waits for it. The old lasting token of a renewal is used up then. */
    hold: null as Promise<void> | null,
    /** The requests that waited. */
    held: 0,
  };
  const server = createServer(async (request, response) => {
    const form = new URLSearchParams(await text(request));
    if (form.get('grant_type') === 'refresh_token') state.renewals++;
    if (state.hold !== null) {
      state.held++;
      await state.hold;
    }
    const answer = (status: number, value: unknown) =>
      response.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(value));
    if (request.url === '/keys') return answer(200, { keys: [await exportJWK(publicKey)] });
    if (request.url === '/v1/models') {
      const ends_at = ends.get(request.headers.authorization?.replace('Bearer ', '') ?? '');
      if (ends_at === undefined) return answer(401, { error: { code: 'invalid_api_key' } });
      if (now_ms() < ends_at) return answer(200, {});
      // The real answer to an ended token, seen on 25 December 2026. It is not a 401.
      return response.writeHead(400, { 'content-type': 'text/plain' }).end('Bad Request');
    }
    if (request.url !== '/token') return answer(200, {});
    if (state.refusal) return answer(state.refusal.status, { error: state.refusal.error });
    const [access_token, refresh_token] = [`access-${randomUUID()}`, `refresh-${randomUUID()}`];
    state.secrets.push(access_token, refresh_token);
    ends.set(access_token, now_ms() + TOKEN_SECONDS * 1000);
    const seconds = Math.floor(now_ms() / 1000);
    const id_token = await new SignJWT({ nonce: form.get('code'), email: 'person@example.invalid' })
      .setProtectedHeader({ alg: 'RS256' })
      .setIssuer(origin)
      .setAudience('issued-client')
      .setSubject('person')
      .setExpirationTime(seconds + 600)
      .sign(privateKey);
    return answer(200, {
      access_token,
      refresh_token,
      id_token,
      expires_in: TOKEN_SECONDS,
      scope: 'openid chatgpt.tokens.use.direct',
    });
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const free = createServer().listen(0, '127.0.0.1');
  await once(free, 'listening');
  const { port } = free.address() as AddressInfo;
  await new Promise((resolve) => free.close(resolve));
  const addresses: OpenAiAddresses = {
    issuer: origin,
    authorize: `${origin}/authorize`,
    token: `${origin}/token`,
    revoke: `${origin}/revoke`,
    keys: `${origin}/keys`,
    api: `${origin}/v1`,
    returns_to: `http://127.0.0.1:${port}/auth/callback`,
  };
  return {
    state,
    addresses,
    /** The address where the browser of a person ends after the page at `address`. */
    person_signs_in(address: string): string {
      const asked = new URL(address).searchParams;
      // The code carries the nonce, so an older sign-in stays good after a newer one.
      const answer = {
        code: asked.get('nonce')!,
        client_id: 'issued-client',
        state: asked.get('state')!,
      };
      return `${asked.get('redirect_uri')}?${new URLSearchParams(answer)}`;
    },
    close: () => server.close(),
  };
}

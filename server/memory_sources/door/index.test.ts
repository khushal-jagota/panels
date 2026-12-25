import { readFileSync } from 'node:fs';
import { request } from 'node:http';
import { request as secure_request } from 'node:https';
import type { Socket } from 'node:net';
import { connect } from 'node:tls';
import { expect, onTestFinished, test } from 'vitest';
import { Door } from './index.ts';

/** Asks as GBrain does: through the proxy, with only the certificate that it got. */
async function ask(settings: Record<string, string>, address: string, pass?: string) {
  const { host, pathname, search } = new URL(address);
  const socket = await new Promise<Socket | null>((resolve, reject) => {
    request(settings.HTTPS_PROXY!, { method: 'CONNECT', path: `${host}:443` })
      .on('connect', ({ statusCode }, open) => resolve(statusCode === 200 ? open : null))
      .on('error', reject)
      .end();
  });
  if (socket === null) return 'no way out';
  const ca = readFileSync(settings.NODE_EXTRA_CA_CERTS!);
  const headers = { authorization: `Bearer ${pass ?? settings.PANELS_PASS}` };
  return await new Promise<number | undefined>((resolve, reject) => {
    secure_request({
      ...{ host, path: pathname + search, headers, defaultPort: 443 },
      createConnection: () => connect({ socket, ca, servername: host }),
    })
      .on('response', (response) => {
        response.resume();
        resolve(response.statusCode);
      })
      .on('error', reject)
      .end();
  });
}

// Risk: with its pass, a process reads another account or service, or finds a way to the internet.
test('a pass opens one service of one account', async () => {
  const asked: unknown[] = [];
  const door = new Door(async ({ account_id }, { endpoint, query }) => {
    asked.push([account_id, endpoint, query]);
    return { status: 200, headers: {}, body: {} };
  });
  onTestFinished(() => door.close());
  const mail = await door.settings({
    account_id: 'a1',
    service: 'gmail',
    person: 'mira@x.example',
  });
  const calendar = await door.settings({
    ...{ account_id: 'a2', service: 'googlecalendar', person: 'mira@x.example' },
  });
  const messages = 'https://gmail.googleapis.com/gmail/v1/users/me/messages?q=in%3Ainbox';
  expect(await ask(mail, messages)).toBe(200);
  expect(asked).toEqual([['a1', '/users/me/messages', { q: 'in:inbox' }]]);
  expect(await ask(mail, `${messages}&labelIds=A&labelIds=B`)).toBe(400);
  expect(await ask(calendar, messages)).toBe(403);
  expect(await ask(mail, messages, 'another')).toBe(401);
  expect(await ask(mail, 'https://example.com/')).toBe('no way out');
  expect(asked).toHaveLength(1);
});

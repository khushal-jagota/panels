import { readFileSync } from 'node:fs';
import { request } from 'node:http';
import { request as secure_request } from 'node:https';
import type { Socket } from 'node:net';
import { connect } from 'node:tls';
import { expect, onTestFinished, test } from 'vitest';
import { is_listed_read } from '../../connections/permissions/logic/built_in_scripts.ts';
import { Door, type Login } from './index.ts';

/** The next page that the last answer named. */
let next: string | undefined;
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
  const headers = { authorization: `Bearer ${pass ?? settings.REGULAR_STAFF_PASS}` };
  return await new Promise<number | undefined>((resolve, reject) => {
    secure_request({
      ...{ host, path: pathname + search, headers, defaultPort: 443 },
      createConnection: () => connect({ socket, ca, servername: host }),
    })
      .on('response', (response) => {
        response.resume();
        next = /<([^>]+)>; rel="next"/.exec(String(response.headers.link))?.[1];
        resolve(response.statusCode);
      })
      .on('error', reject)
      .end();
  });
}

const login = (id: string) => ({ account_id: id, connector_id: id }) as Login;

// Risk: with its pass, a process reads another account or service, or finds a way to the internet, or
// a list of GitHub ends after its first page.
test('a pass opens one service of one account', async () => {
  const asked: unknown[] = [];
  const door = new Door(async ({ login, service }, { method, endpoint, query }) => {
    asked.push([login.connector_id, endpoint, query]);
    if (!is_listed_read('memory', service, 'request', { method, endpoint }))
      return { status: 403, headers: {}, body: {} };
    const link = '<https://api.github.com/repositories/77/issues?page=2>; rel="next"';
    const headers: Record<string, string> = service === 'github' ? { link } : {};
    return { status: 200, headers, body: {} };
  });
  onTestFinished(() => door.close());
  const mail = await door.settings({
    login: login('a1'),
    service: 'gmail',
    person: 'mira@x.example',
  });
  const calendar = await door.settings({
    ...{ login: login('a2'), service: 'googlecalendar', person: 'mira@x.example' },
  });
  const messages = 'https://gmail.googleapis.com/gmail/v1/users/me/messages?q=in%3Ainbox';
  expect(await ask(mail, messages)).toBe(200);
  expect(asked).toEqual([['a1', '/users/me/messages', { q: 'in:inbox' }]]);
  expect(await ask(mail, `${messages}&labelIds=A&labelIds=B`)).toBe(400);
  expect(await ask(calendar, messages)).toBe(403);
  expect(await ask(mail, messages, 'another')).toBe(401);
  expect(await ask(mail, 'https://example.com/')).toBe('no way out');
  expect(asked).toHaveLength(1);

  const base = 'https://www.googleapis.com/calendar/v3/calendars';
  const holiday = 'en.uk%23holiday%40group.v.calendar.google.com';
  expect(await ask(calendar, `${base}/${holiday}/events`)).toBe(200);
  expect(await ask(calendar, `${base}/${holiday}/events/a%23b`)).toBe(403);
  expect(await ask(calendar, `${base}/a%23%2Fb/events`)).toBe(403);
  expect(await ask(calendar, `${base}/a%2523b/events`)).toBe(403);
  // GitHub names the second page in its own way.
  const github = await door.settings({ login: login('a3'), service: 'github', person: 'mira' });
  expect(await ask(github, 'https://api.github.com/repos/mira/site/issues')).toBe(200);
  expect(await ask(github, next!)).toBe(200);
  expect(asked.at(-1)).toEqual(['a3', '/repositories/77/issues', { page: '2' }]);
  expect(await ask(github, 'https://api.github.com/repositories/77/contents/x')).toBe(403);
  // A reading keeps its own login when somebody else signs in to the account.
  const other = { ...login('a3'), connector_id: 'a4' };
  const next_person = await door.settings({ login: other, service: 'github', person: 'noor' });
  const site = 'https://api.github.com/repos/mira/site/issues';
  for (const [settings, used] of [
    [github, 'a3'],
    [next_person, 'a4'],
  ] as const) {
    await ask(settings, site);
    expect(asked.at(-1)).toEqual([used, '/repos/mira/site/issues', {}]);
  }
});

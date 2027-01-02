/** The real connector with an invented network: which address leaves for the input of a tool. */
import dns from 'node:dns/promises';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createConnectorRuntime } from '@oomol-lab/open-connector';
import { expect } from 'vitest';
import type { OwnedChildProcesses } from '../../lifecycle/contracts.ts';
import { act } from '../act.ts';
import { ConnectorClient } from '../connector/client.ts';
import {
  address_call,
  send_to_plain_address,
  watch_addresses,
  with_plain_addresses,
} from '../connector/plain_addresses.ts';
import { ConnectorProcess } from '../connector/process.ts';
import { fill_store, new_key, passphrase } from '../vault.ts';

const ADMIN = 'a'.repeat(40);
const SERVICES = [
  'github',
  'outlook_calendar',
  'googlecalendar',
  'gmail',
  'googledrive',
  'bouncer',
];
const REPOSITORY = { owner: 'me', repo: 'toy' };

/** Risk: the person allows one tool on one thing, and the input sends the request to another. */
export async function check_tool_addresses(children: OwnedChildProcesses): Promise<void> {
  const cleanups: (() => unknown)[] = [];
  const real_lookup = dns.lookup;
  const real_fetch = globalThis.fetch;
  const folder = mkdtempSync(join(tmpdir(), 'addresses-'));
  cleanups.push(() => rmSync(folder, { recursive: true, force: true }));
  const key = new_key();
  mkdirSync(join(folder, 'process'));
  const fill = (directory: string) =>
    fill_store(directory, key, {
      mcp_services: [],
      logins: SERVICES.map((service) => ({
        id: 'login-' + service,
        service,
        connection_name: 'default',
        value: JSON.stringify({
          ...(service === 'bouncer'
            ? { authType: 'api_key', apiKey: 'invented', values: { apiKey: 'invented' } }
            : { authType: 'oauth2' }),
          accessToken: 'invented',
          tokenType: 'Bearer',
          expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
          profile: { accountId: 'a', displayName: 'A', grantedScopes: [] },
          metadata: {},
        }),
      })),
    });
  try {
    // The connector process refuses before it looks for the service, so this needs no network.
    const connector = new ConnectorProcess(children, () => ({
      directory: join(folder, 'process'),
      encryption_key: passphrase(key),
      fill: () => fill(join(folder, 'process')),
    }));
    cleanups.push(() => connector.stop());
    const input = { ...REPOSITORY, path: '../../../me/site', message: 'x', sha: 'a' };
    expect(
      await new ConnectorClient(connector).run(
        'github',
        'delete_file',
        'login-github',
        input,
        false,
      ),
    ).toMatchObject({
      ok: false,
      code: 'address_refused',
      message: expect.stringContaining('nothing was changed'),
      unclear: false,
    });

    const directory = join(folder, 'here');
    const runtime = await createConnectorRuntime({
      dataDir: directory,
      publicOrigin: 'http://localhost',
      adminToken: ADMIN,
      runtimeToken: ADMIN,
      encryptionKey: passphrase(key),
    });
    cleanups.push(() => runtime.close());
    fill(directory);
    const sent: { line: string; body: string; login: string | null }[] = [];
    let answers: Response[] = [];
    cleanups.push(() => {
      dns.lookup = real_lookup;
      globalThis.fetch = real_fetch;
      syncBuiltinESMExports();
    });
    dns.lookup = (async () => [{ address: '93.184.216.34', family: 4 }]) as never;
    syncBuiltinESMExports();
    cleanups.push(watch_addresses());
    let version: string | null = null;
    let prefer: string | null = null;
    const invented_network = (async (input: string | URL | Request, init?: RequestInit) => {
      const request = new Request(input, init);
      version = request.headers.get('if-match');
      prefer = request.headers.get('prefer');
      sent.push({
        line: `${request.method} ${request.url}`,
        body: await request.text(),
        login: request.headers.get('authorization'),
      });
      return answers.shift() ?? Response.json({ id: 'me' });
    }) as typeof fetch;
    globalThis.fetch = (input, init) => send_to_plain_address(invented_network, input, init);
    const run = async (name: string, input: object) => {
      sent.length = 0;
      const [service] = name.split('.');
      const direct = name === service;
      const body = JSON.stringify(direct ? input : { input });
      const call = address_call(body);
      await with_plain_addresses(call, () =>
        runtime.fetch(
          new Request('http://localhost' + (direct ? `/v1/proxy/${name}` : `/v1/actions/${name}`), {
            method: 'POST',
            headers: {
              authorization: `Bearer ${ADMIN}`,
              'content-type': 'application/json',
              'x-oo-connector-app-id': `login-${service}`,
            },
            body,
          }),
        ),
      ).then((answer) => answer.text());
      return { refused: call.refused, lines: sent.map(({ line }) => line) };
    };

    // A package update must neither strip a home edit nor give those fields to an agent.
    const client = new ConnectorClient({
      async call(_, call) {
        const answer = await runtime.fetch(
          new Request('http://localhost' + call.path, {
            ...call,
            headers: { ...call.headers, authorization: 'Bearer ' + ADMIN },
          }),
        );
        return {
          status: answer.status,
          body: await answer.text(),
          refusal: null,
          unanswered: false,
        };
      },
      async rest() {},
      async stop() {},
    });
    const account = {
      service: 'googlecalendar',
      service_name: 'Google Calendar',
      connector_service: 'googlecalendar',
      mcp_address: null,
    };
    const edit = {
      calendarId: 'team@example.org',
      eventId: 'event1',
      ifMatch: '"seen"',
      event: {
        summary: 'Walk',
        guestsCanInviteOthers: false,
        attendeesOmitted: true,
        attendees: [{ email: 'one@example.org', responseStatus: 'accepted', comment: 'Yes' }],
        conferenceData: null,
      },
    };
    const patch = (home: boolean) =>
      act(client, account, 'login-googlecalendar', 'patch_event', edit, async () => false, home);
    expect((await patch(true)).result).toEqual({ state: 'done', result: { id: 'me' } });
    expect(sent[0]!.line).toBe(
      'PATCH https://www.googleapis.com/calendar/v3/calendars/team%40example.org/events/event1?sendUpdates=all&conferenceDataVersion=1',
    );
    expect(JSON.parse(sent[0]!.body)).toEqual(edit.event);
    expect(version).toBe('"seen"');
    sent.length = 0;
    await patch(false);
    for (const request of sent) {
      expect(JSON.parse(request.body)).not.toHaveProperty('attendeesOmitted');
      expect(JSON.parse(request.body)).not.toHaveProperty('guestsCanInviteOthers');
      expect(version).toBeNull();
    }

    const outlook = {
      ...account,
      service: 'outlook_calendar',
      connector_service: 'outlook_calendar',
      service_name: 'Outlook Calendar',
    };
    const body = {
      hideAttendees: true,
      reminderMinutesBeforeStart: 10,
      singleValueExtendedProperties: [
        { id: 'String {9799c85d-57ee-47a2-a452-d7a46846fb29} Name Reminders', value: '[]' },
      ],
    };
    const edit_outlook = (home: boolean) =>
      act(
        client,
        outlook,
        'login-outlook_calendar',
        'update_event',
        { eventId: 'one', body, ifMatch: 'W/"seen"' },
        async () => false,
        home,
      );
    sent.length = 0;
    expect((await edit_outlook(true)).result).toEqual({ state: 'done', result: { id: 'me' } });
    expect(sent[0]!.line).toBe('PATCH https://graph.microsoft.com/v1.0/me/events/one');
    expect(JSON.parse(sent[0]!.body)).toEqual(body);
    expect(version).toBe('W/"seen"');
    expect(prefer).toContain('IdType="ImmutableId"');
    sent.length = 0;
    await edit_outlook(false);
    expect(sent).toHaveLength(0);

    const file = (path: string) => ({ ...REPOSITORY, path, message: 'x', sha: 'a' });
    const label = (name: string) => ({ ...REPOSITORY, name });
    const calendar = { calendarId: 'primary' };
    const moved: [string, object][] = [
      ...[
        '../../../me/site',
        '..',
        'a/../b',
        './a',
        '%2e%2e/%2E./x',
        '%252e%252e/x',
        '..%2f..',
        '..\\..\\x',
        'a\\..',
      ].map((path): [string, object] => ['github.delete_file', file(path)]),
      ['github.delete_ref', { ...REPOSITORY, ref: 'heads/../../../../../me/site' }],
      ...['..', '.', '%2e%2e', '../../x'].map((name): [string, object] => [
        'github.delete_label',
        label(name),
      ]),
      ['github.delete_label', { ...REPOSITORY, repo: '..', name: 'x' }],
      ['googlecalendar.delete_event', { ...calendar, eventId: '..' }],
      ['googlecalendar.delete_event', { calendarId: '..', eventId: 'x' }],
      ['gmail.delete_label', { labelId: '..' }],
      ['gmail.move_to_trash', { messageId: '..' }],
      ['googledrive.files.delete', { fileId: '..' }],
      // This service writes the ID as it came, and without its end this is another request.
      ...[
        '5?',
        '5?x=1',
        '5?\tx=1',
        '5\n#',
        '5/.\r./6',
        '5#',
        '5/../6',
        '5\\..\\6',
        '5/%2e%2e/6',
      ].map((id): [string, object] => ['bouncer.finish_batch', { batchId: id }]),
    ];
    for (const [name, input] of moved)
      expect([name, input, await run(name, input)]).toEqual([
        name,
        input,
        { refused: true, lines: [] },
      ]);

    // The connector reads an address before it sends. The last gate must not count on that.
    const service = 'https://api.service.example';
    const send = async (address: string, input: string) => {
      sent.length = 0;
      const call = address_call(JSON.stringify({ input }));
      const error = await with_plain_addresses(call, () => globalThis.fetch(address)).then(
        () => null,
        String,
      );
      return { refused: call.refused, error, count: sent.length };
    };
    for (const [address, input] of [
      [
        `https://api.github.com/repos/me/toy/contents/${'../'.repeat(3)}me/site`,
        '../../../me/site',
      ],
      [`${service}/things/5?x=1/labels`, '5?x=1'],
      [`${service}/things/5?\tx=1/labels`, '5?\tx=1'],
      ...['@evil.example', 'x@evil.example', '.evil.example', '%2eevil.example', ':8443'].flatMap(
        (input) => [
          [service + input, input],
          [`${service + input}/things`, input],
        ],
      ),
      ['https://api.service.com.zip', '.zip'],
      ['https://api.service.comevil.example/things', 'evil.example'],
    ] as [string, string][])
      expect([address, await send(address, input)]).toEqual([
        address,
        { refused: true, error: expect.stringContaining('moves the address'), count: 0 },
      ]);
    // These are only equal to a part of the address.
    for (const [address, input] of [
      ['https://api.service.com', 'com'],
      ['https://api.service.com', '.com'],
      ['https://api.service.com/things', '.service.com'],
      ['https://api.service.com/things', 'service.com'],
      ['https://api.service.com/things?a.b', 'a.b'],
    ] as const)
      expect([address, input, await send(address, input)]).toEqual([
        address,
        input,
        { refused: false, error: null, count: 1 },
      ]);

    // A name with these letters is still a name.
    const github = 'https://api.github.com/repos/me/toy';
    for (const [name, input, line] of [
      ['github.delete_file', file('docs//a?b#c.md'), `DELETE ${github}/contents/docs/a%3Fb%23c.md`],
      ['github.delete_file', file('.github/a..b'), `DELETE ${github}/contents/.github/a..b`],
      [
        'github.delete_label',
        label('feature/x?y#z'),
        `DELETE ${github}/labels/feature%2Fx%3Fy%23z`,
      ],
      [
        'github.delete_ref',
        { ...REPOSITORY, ref: 'heads/feature/x' },
        `DELETE ${github}/git/refs/heads/feature/x`,
      ],
      [
        'bouncer.finish_batch',
        { batchId: '5' },
        'POST https://api.usebouncer.com/v1.1/email/verify/batch/5/finish',
      ],
    ] as const)
      expect(await run(name, input)).toEqual({ refused: false, lines: [line] });
    const text = 'see ../../x, https://api.github.com/a/../b#c and 5?';
    const write = await run('github.create_or_update_file', {
      ...file('a.md'),
      message: text,
      content: text,
    });
    expect(write).toEqual({ refused: false, lines: [`PUT ${github}/contents/a.md`] });
    expect(JSON.parse(sent[0]!.body)).toMatchObject({
      message: text,
      content: Buffer.from(text).toString('base64'),
    });
    for (const endpoint of [
      '/../x',
      '/a/%2e%2e/x',
      '/a\\..\\x',
      '//invented.example/x',
      'https://invented.example/x',
    ])
      expect((await run('github', { method: 'GET', endpoint })).lines).toEqual([]);

    // The service itself can name another address. Another host gets no login.
    const redirect = (location: string) =>
      new Response(null, { status: 307, headers: { location } });
    answers = [
      redirect('../../../../repositories/7/contents/a.md'),
      redirect('https://invented.example/x'),
    ];
    expect((await run('github.delete_file', file('a.md'))).lines).toEqual([
      `DELETE ${github}/contents/a.md`,
      'DELETE https://api.github.com/repositories/7/contents/a.md',
      'DELETE https://invented.example/x',
    ]);
    expect(sent.map(({ login }) => login)).toEqual(['Bearer invented', 'Bearer invented', null]);
  } finally {
    for (const cleanup of cleanups.reverse()) await cleanup();
  }
}

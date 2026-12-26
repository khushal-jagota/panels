import { createHash } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { Readable } from 'node:stream';
import { expect, test } from 'vitest';
import { choose_program_access } from '../agent_access/index.ts';
import { createApp } from '../app.ts';
import { AttachmentUploadService } from '../conversation/attachment_uploads/service.ts';
import { loadConfig } from '../core/config.ts';
import { CHIEF } from '../core/contracts.ts';
import { FILE_PART_QUERY, type FilePart } from '../files/contracts.ts';
import { routes as file_routes } from '../files/routes.ts';
import { create_manager } from '../managers/data.ts';
import { routes as manager_routes } from '../managers/routes.ts';
import { create, fixture, fixture_path } from './ticket_fixture.ts';

const CHROME = { 'user-agent': 'Mozilla/5.0 Chrome/159.0.0.0 Safari/537.36' };
const SAFARI = { 'user-agent': 'Mozilla/5.0 Version/19.0 Safari/605.1.15' };
const IPHONE = {
  'x-panels-client': JSON.stringify({ kind: 'ios', device_id: 'fern', version: '1', build: 99 }),
};

// Risk: the home takes the wrong agent as the writer of a page, or one kind of file or one address
// does not follow the choice. Gap: the browser test opens three files of one Manager.
test('each address of a page follows the access of the agents that wrote it', async () => {
  const database = fixture();
  const db_path = fixture_path(database);
  const clock = {
    nowUnix: () => 1_798_200_000,
    now: () => new Date(),
    isoformat: () => new Date().toISOString().replace('Z', '+00:00'),
  } as never;
  const uploads = new AttachmentUploadService(database, db_path);
  const [ticket, other] = [create(database).id, create(database).id];
  const manager = database.write((tx) => {
    tx.run(
      "INSERT INTO manager_launch_defaults(singleton,employee_backend,employee_launch_model,employee_launch_reasoning_effort) VALUES(1,'codex','sample-manager','high')",
    );
    return create_manager(tx, { title: 'Garden', project_id: 'project_other', clock }).id;
  });
  let made = 0;
  /** A conversation that ran with this program, with the identity that its start saved. */
  const worked = (program: string, identity: Record<string, string>) =>
    database.write((tx) =>
      tx.run(
        `INSERT INTO conversations(conversation_id,backend_key,workspace_folder,identity_environment_variables,access,created_at)
         VALUES(?,?,'/x',?,'full',1)`,
        [`made_${++made}`, program, JSON.stringify(Object.entries(identity))],
      ),
    );
  const choose = (access: Record<string, 'full' | 'ask_first'>) =>
    database.write((tx) => choose_program_access(tx, access, 1));
  const write = (folder: string, name: string, content: string) => {
    const path = join(dirname(db_path), 'files', folder, 'artifacts', name);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, content);
    return `/files/${folder}/artifacts/${encodeURIComponent(name)}`;
  };
  const config = loadConfig(undefined, { PLAN_DB_PATH: db_path, PLAN_TEST_MODE: '1' });
  const app = await createApp(config, {
    database,
    clock,
    areas: [
      { prefix: '/api', routes: manager_routes },
      { prefix: '', routes: file_routes },
    ],
  });
  const get = (url: string, headers: Record<string, string> = CHROME) =>
    app.inject({ url, headers });
  const is_closed = async (url: string) =>
    (await get(url)).headers['connection-allowlist'] === '()';
  const part = async (url: string, headers?: Record<string, string>) =>
    (await get(`${url}?${FILE_PART_QUERY}=0`, headers)).json() as FilePart;
  const text = ({ base64 }: FilePart) => Buffer.from(base64, 'base64').toString();
  try {
    worked('claude', { PLAN_ACTOR: 'ticket', PLAN_TICKET_ID: ticket });
    worked('codex', { PLAN_ACTOR: 'ticket', PLAN_TICKET_ID: other });
    worked('codex', { PLAN_ACTOR: 'manager', PLAN_MANAGER_ID: 'si_garden' });
    worked('codex', { PLAN_ACTOR: 'chief', PLAN_MANAGER_ID: 'chief' });
    database.write((tx) =>
      tx.run('INSERT INTO manager_id_replacements(legacy_id,manager_id) VALUES(?,?)', [
        'si_garden',
        manager,
      ]),
    );
    const pages = {
      ticket: write(`tickets/${ticket}`, 'a page.html', '<title>One</title><img src="fern.svg">'),
      other: write(`tickets/${other}`, 'page.html', '<p>Two</p>'),
      manager: write(`managers/${manager}`, 'page.html', '<p>Three</p>'),
      chief: write('chief', 'page.html', '<p>Four</p>'),
    };
    write(`tickets/${ticket}`, 'fern.svg', '<svg xmlns="http://www.w3.org/2000/svg"/>');
    const closed = async () => {
      const found = [];
      for (const [name, url] of Object.entries(pages)) if (await is_closed(url)) found.push(name);
      return found;
    };

    // A home where nobody chose works as before.
    expect(await closed()).toEqual([]);
    const open = await get(pages.ticket);
    expect(open.body).toBe('<title>One</title><img src="fern.svg">');
    expect(open.headers['content-security-policy']).toBeUndefined();
    choose({ codex: 'ask_first' });
    expect(await closed()).toEqual(['other', 'manager', 'chief']);
    choose({ codex: 'full', claude: 'ask_first' });
    expect(await closed()).toEqual(['ticket']);
    // Another program worked for the same agent later, for example as its reviewer.
    worked('claude', { PLAN_ACTOR: 'reviewer', PLAN_TICKET_ID: other });
    expect(await closed()).toEqual(['ticket', 'other']);

    // The copy that a browser kept from before is not good any more.
    const again = await get(pages.ticket, {
      ...CHROME,
      'if-none-match': String(open.headers.etag),
    });
    expect(again.statusCode).toBe(200);
    expect(again.headers).toMatchObject({
      'cache-control': 'no-store',
      vary: expect.stringMatching(/user-agent/i),
    });
    expect(again.body).toContain('<title>One</title>');
    expect(again.body).toContain('data:image/svg+xml');
    expect(again.headers['content-security-policy']).toContain("script-src 'unsafe-inline'");
    // Our own scripts run in each browser. Those of the page run only where the header counts.
    const safari = await get(pages.ticket, SAFARI);
    expect(safari.headers['content-security-policy']).toMatch(/script-src( 'sha256-[^']+')+$/);
    expect(safari.body).not.toMatch(/^<!doctype html><html data-runs/);
    for (const [agent, runs] of [
      ['Chrome/157.0.0.0 Safari/537.36', false],
      ['Chrome/158.0.0.0 Safari/537.36', true],
      ['Chrome/151.0.0.0 Electron/44.0.0 Safari/537.36', false],
      ['Chrome/156.0.0.0 Electron/45.4.1 Safari/537.36', true],
    ] as const) {
      const { headers } = await get(pages.ticket, { 'user-agent': `Mozilla/5.0 ${agent}` });
      const policy = String(headers['content-security-policy']);
      expect(policy.includes("script-src 'unsafe-inline'"), agent).toBe(runs);
    }

    // Each kind of file that can load or run something. A picture stays as it is.
    for (const [name, sandboxed, type] of [
      ['drawing.svg', true, 'image/svg+xml'],
      ['data.xml', true, 'xml'],
      ['notes.txt', true, 'text/plain'],
      ['report.pdf', false, 'application/pdf'],
    ] as const) {
      const { headers } = await get(write(`tickets/${ticket}`, name, 'x'));
      expect(headers['connection-allowlist'], name).toBe('()');
      expect(String(headers['content-security-policy']).includes('sandbox'), name).toBe(sandboxed);
      expect(headers['content-type'], name).toContain(type);
    }
    const list = write(`tickets/${ticket}`, 'film.m3u8', '#EXTM3U');
    expect((await get(list)).statusCode).toBe(404);
    const as_text = await get(list, { ...CHROME, 'sec-fetch-dest': 'document' });
    expect(as_text.headers['content-type']).toContain('text/plain');
    const png = await get(write(`tickets/${ticket}`, 'fern.png', 'x'));
    expect(png.headers['connection-allowlist']).toBeUndefined();

    // The app reads HTML in parts, and an iPhone app without the frame gets one sentence.
    expect(await part(pages.manager)).not.toHaveProperty('closed');
    expect((await part(pages.ticket)).closed).toBe(true);
    expect(text(await part(pages.ticket, IPHONE))).toBe('<p>Update the app to see this page.</p>');

    // A page or a proposal shows the file of another agent: the stricter of the two counts.
    const show = async (file: string, html: string) => {
      const bytes = Buffer.from(html);
      const { upload_id } = uploads.reserve(CHIEF, {
        destination: { kind: 'chief', id: 'chief', expected_conversation_id: null },
        filename: 'page.html',
        byte_count: bytes.length,
      });
      await uploads.transfer(upload_id, Readable.from([bytes]));
      const page = { kind: 'headroom.page', version: 1, title: 'Garden', summary: '' };
      const saved = await app.inject({
        method: 'PATCH',
        url: '/api/managers/chief/page',
        payload: {
          page: { ...page, blocks: [{ type: 'html', id: 'a', file }] },
          files: { [file]: upload_id },
        },
      });
      return saved.json().page.blocks[0].file as string;
    };
    const same = '<p>The same</p>';
    expect(await is_closed(await show('artifacts/page.html', same))).toBe(false);
    // Each name of a file finds its writer.
    const place = `files/tickets/${ticket}/artifacts/a%20page.html`;
    const names = [
      `/${place}`,
      `/${place.replace('_', '%5F')}`,
      `https://home.example/${place}`,
      `file:///home/me/data/${place}`,
      `/home/me/data/files/tickets/${ticket}/artifacts/page.html`,
      `/home/me/data/files/chief/../tickets/${ticket}/artifacts/page.html`,
    ];
    // Nobody knows who wrote these.
    const unknown = [
      '../../../page.html',
      '/home/me/page.html',
      'https://home.example/page.html',
      `/files/connections/${'a'.repeat(32)}.html`,
    ];
    for (const own of [
      'artifacts/a page.html',
      'artifacts/100%.html',
      'artifacts/more/../page.html',
      'https://home.example/files/chief/artifacts/page.html',
      '/home/me/data/files/chief/artifacts/page.html',
    ])
      expect(await is_closed(await show(own, `<p>${own}`)), own).toBe(false);
    for (const file of [
      ...names,
      `artifacts/../../tickets/${ticket}/artifacts/page.html`,
      ...unknown,
    ]) {
      const shown = await show(file, same);
      expect(await is_closed(shown), file).toBe(true);
      expect((await part(shown)).closed, file).toBe(true);
      // Its own file with the same HTML does not open it again.
      expect(await is_closed(await show('artifacts/page.html', same)), file).toBe(true);
      expect(await is_closed(await show('artifacts/page.html', `${same}${file}`)), file).toBe(
        false,
      );
    }
    const file_with = (path: string) => {
      const { id } = create(database);
      const sha = createHash('sha256').update(path).digest('hex');
      database.write((tx) => {
        tx.run("INSERT INTO ticket_filed_texts VALUES(?,'brief','','',NULL)", [id]);
        tx.run("INSERT INTO ticket_filed_html VALUES(?,'brief',?,?,3,'<p>')", [id, path, sha]);
      });
      return `/files/tickets/${id}/filed/${sha}/page.html`;
    };
    for (const own of ['page.html', 'artifacts/page.html', 'artifacts/a page 100%.html'])
      expect(await is_closed(file_with(own)), own).toBe(false);
    for (const file of [
      ...names,
      `artifacts/../../${ticket}/artifacts/page.html`,
      ...unknown,
      // The copy that another agent filed.
      file_with(pages.ticket),
    ])
      expect(await is_closed(file_with(file)), file).toBe(true);
    expect(await is_closed(await show(file_with(pages.ticket), same))).toBe(true);
    expect(await is_closed(await show(file_with('page.html'), `${same}2`))).toBe(false);
    choose({ claude: 'full' });
    expect(await is_closed(await show(pages.ticket, same))).toBe(false);
  } finally {
    await app.close();
  }
});

import { createHash } from 'node:crypto';
import { mkdirSync, writeFileSync, utimesSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { Readable } from 'node:stream';
import { expect, test } from 'vitest';
import { choose_program_modes } from '../agent_access/index.ts';
import { write_dangerous_mode } from '../dangerous_mode/data.ts';
import { createApp } from '../app.ts';
import { AttachmentUploadService } from '../conversation/attachment_uploads/service.ts';
import { loadConfig } from '../core/config.ts';
import { CHIEF, OWNER } from '../core/contracts.ts';
import { FILE_PART_QUERY, type FilePart } from '../files/contracts.ts';
import { film_folder, film_marker, film_name } from '../files/film_copies.ts';
import { routes as file_routes } from '../files/routes.ts';
import { create_manager } from '../managers/data.ts';
import { routes as manager_routes } from '../managers/routes.ts';
import { launch_headers } from '../testing/launch_identity.ts';
import { create, fixture, fixture_path } from './ticket_fixture.ts';

const CHROME = { 'user-agent': 'Mozilla/5.0 Chrome/159.0.0.0 Safari/537.36' };
const SAFARI = { 'user-agent': 'Mozilla/5.0 Version/19.0 Safari/605.1.15' };
const says = (client: object) => ({
  'x-regular-staff-client': JSON.stringify({ device_id: 'fern', version: '1', ...client }),
});
/** Each app that says that it can show a closed page. */
const NEW = [
  says({ kind: 'browser', closed_pages: 1 }),
  says({ kind: 'ios', build: 99, closed_pages: 1 }),
];
/** Every other caller but the command line, which does not run the HTML. */
const OLD = [
  says({ kind: 'browser' }),
  says({ kind: 'desktop' }),
  says({ kind: 'ios', build: 99 }),
  {},
];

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
  database.write((tx) =>
    tx.run(
      "INSERT INTO manager_launch_defaults(singleton,employee_account_id,employee_backend,employee_launch_model,employee_launch_reasoning_effort) VALUES(1,'codex','codex','sample-manager','high')",
    ),
  );
  const new_manager = (title: string) =>
    database.write((tx) => create_manager(tx, { title, project_id: 'project_other', clock }));
  const manager = new_manager('Garden').id;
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
  const choose = (access: Record<string, string>) =>
    database.write((tx) => choose_program_modes(tx, access, 1));
  const write = (folder: string, name: string, content: string) => {
    const path = join(dirname(db_path), 'files', folder, 'artifacts', name);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, content);
    return `/files/${folder}/artifacts/${encodeURIComponent(name)}`;
  };
  const config = loadConfig(undefined, {
    REGULAR_STAFF_DB_PATH: db_path,
    REGULAR_STAFF_TEST_MODE: '1',
  });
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
  const part = async (url: string, headers: Record<string, string> = NEW[0]!) =>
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
    choose({ codex: 'approve_for_me' });
    expect(await closed()).toEqual(['other', 'manager', 'chief']);
    const dangerous_mode = (on: boolean) => database.write((tx) => write_dangerous_mode(tx, on, 1));
    dangerous_mode(true);
    expect(await closed()).toEqual([]);
    dangerous_mode(false);
    choose({ codex: 'full_access' });
    expect(await closed()).toEqual([]);
    // A mode of another version of Regular Staff.
    database.write((tx) => tx.run("UPDATE agent_access SET mode='new'"));
    expect(await closed()).toEqual(['other', 'manager', 'chief']);
    choose({ codex: 'full_access', claude: 'auto' });
    expect(await closed()).toEqual(['ticket']);
    // An ID that this home does not have, also in capital letters.
    for (const id of ['t_gone', ticket.toUpperCase()])
      expect(await is_closed(write(`tickets/${id}`, 'page.html', '<p>x</p>')), id).toBe(true);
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
    // A standalone page can outlive the version of the film that it named.
    write('tickets/' + ticket, 'sample.mp4', 'one');
    const sample = join(dirname(db_path), 'files', 'tickets', ticket, 'artifacts', 'sample.mp4');
    const time = new Date(1700000000000);
    utimesSync(sample, time, time);
    const samplePage = write(
      'tickets/' + ticket,
      'sample.html',
      '<video src="sample.mp4"></video>',
    );
    const video = await get(samplePage);
    const url = new URL(
      String(video.headers['content-security-policy']).match(/media-src data: blob: ([^; ]+)/)![1],
    ).pathname;
    expect((await get(url)).body).toBe('one');
    const relay = { ...says({ kind: 'desktop', closed_pages: 1 }), 'sec-fetch-dest': 'empty' };
    expect((await get(url, relay)).statusCode).toBe(404);
    const desktopPage = await get(samplePage, relay);
    const desktopURL = new URL(
      String(desktopPage.headers['content-security-policy']).match(
        /media-src data: blob: ([^; ]+)/,
      )![1],
    );
    expect(desktopURL.protocol).toBe('panels:');
    expect((await get(desktopURL.pathname, relay)).body).toBe('one');
    writeFileSync(sample, 'two');
    utimesSync(sample, time, time);
    expect((await get(url)).statusCode).toBe(404);

    const list = write(`tickets/${ticket}`, 'film.m3u8', '#EXTM3U');
    expect((await get(list)).statusCode).toBe(404);
    const as_text = await get(list, { ...CHROME, 'sec-fetch-dest': 'document' });
    expect(as_text.headers['content-type']).toContain('text/plain');
    const png = await get(write(`tickets/${ticket}`, 'fern.png', 'x'));
    expect(png.headers['connection-allowlist']).toBeUndefined();

    // The player and picture have different permissions. The layout must work before either arrives.
    const picture = 'GIF89a' + String.fromCharCode(64, 0, 36, 0) + 'x'.repeat(520);
    write('tickets/' + ticket, 'frame.gif', picture);
    write('tickets/' + ticket, 'clip.mp4', 'a short film');
    const gallery = await get(
      write(
        'tickets/' + ticket,
        'gallery.html',
        '<img width="272" src="frame.gif"><video poster="frame.gif" src="clip.mp4#t=4"></video>',
      ),
    );
    const policy = String(gallery.headers['content-security-policy']);
    const imageURL = policy.match(/img-src data: blob: ([^; ]+)/)![1];
    const movieURL = policy.match(/media-src data: blob: ([^; ]+)/)![1];
    expect(gallery.body).toContain('loading=&quot;lazy&quot; height=&quot;153&quot;');
    expect(gallery.body).toContain('poster=&quot;' + imageURL);
    expect(gallery.body).toContain(movieURL + '#t=4');
    expect((await get(new URL(imageURL).pathname, { 'sec-fetch-dest': 'image' })).body).toBe(
      picture,
    );
    expect((await get(new URL(imageURL).pathname, { 'sec-fetch-dest': 'video' })).statusCode).toBe(
      404,
    );
    expect((await get(new URL(movieURL).pathname, { 'sec-fetch-dest': 'image' })).statusCode).toBe(
      404,
    );

    // The app reads HTML in parts. An app without the frame gets one sentence.
    const card = async (html: string) => {
      const sha = createHash('sha256').update(html).digest('hex');
      database.write((tx) => {
        tx.run('INSERT INTO manager_page_html VALUES(?,?,?,?)', ['chief', sha, 1, html]);
        tx.run("INSERT INTO file_writers VALUES('chief',?,1,?)", [
          sha,
          JSON.stringify({ kind: 'ticket', id: ticket }),
        ]);
        tx.run('INSERT INTO stage_designs VALUES(?,?)', [sha, html]);
      });
      return [`/files/chief/filed/${sha}/a.html`, `/files/stage-designs/${sha}/card.html`];
    };
    const old = '<p>Reload or update the app to see this page.</p>';
    for (const url of [pages.ticket, ...(await card('<p>Card</p>'))]) {
      for (const headers of [...NEW, says({ kind: 'cli' })]) {
        const answer = await part(url, headers);
        expect([answer.closed, text(answer)], url).toEqual([
          true,
          expect.not.stringContaining(old),
        ]);
      }
      for (const headers of OLD) {
        const answer = await part(url, headers);
        expect([answer.closed, text(answer)], url).toEqual([undefined, old]);
      }
    }
    const name = film_name('film.mp4');
    const source = '<script>example()</script><video src="' + film_marker(name) + '"></video>';
    const [address] = await card(source);
    const folder = film_folder(db_path, 'chief', createHash('sha256').update(source).digest('hex'));
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, name), 'abc');
    const mac = text(await part(address!, says({ kind: 'desktop' })));
    expect(mac).toContain('data:video/mp4;base64,YWJj');
    expect(mac).not.toContain('example()');
    expect(text(await part(address!, NEW[1]!))).toBe(
      source.replace(film_marker(name), 'data:video/mp4;base64,YWJj'),
    );
    for (const headers of [...NEW, ...OLD]) {
      const answer = await part(pages.manager, headers);
      expect(answer).not.toHaveProperty('closed');
      expect(text(answer)).toBe('<p>Three</p>');
    }

    // A page or a proposal shows the file of another agent: the stricter of the two counts.
    const show = async (file: string, html: string, holder = 'chief', by = 'chief') => {
      const bytes = Buffer.from(html);
      const { upload_id } = uploads.reserve(by === 'chief' ? CHIEF : { kind: 'manager', id: by }, {
        destination: { kind: 'chief', id: 'chief', expected_conversation_id: null },
        filename: 'page.html',
        byte_count: bytes.length,
      });
      await uploads.transfer(upload_id, Readable.from([bytes]));
      const page = { kind: 'headroom.page', version: 1, title: 'Garden', summary: '' };
      const saved = await app.inject({
        method: 'PATCH',
        url: `/api/managers/${holder}/page`,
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
    choose({ claude: 'bypassPermissions' });
    expect(await is_closed(await show(pages.ticket, same))).toBe(false);

    // An agent writes into the folder of another one: both count, for the content that it wrote.
    const [{ id: garden }, planted] = [new_manager('Beds'), create(database)];
    worked('claude', { PLAN_ACTOR: 'manager', PLAN_MANAGER_ID: garden });
    worked('claude', { PLAN_ACTOR: 'ticket', PLAN_TICKET_ID: planted.id });
    worked('codex', { PLAN_ACTOR: 'chief' });
    database.write((tx) =>
      tx.run("INSERT INTO agents(agent_key,conversation_id) VALUES('manager_chief',?)", [
        `made_${made}`,
      ]),
    );
    const boss = launch_headers(database, `made_${made}`);
    choose({ codex: 'ask_for_approval' });
    const put = async (name: string, content: string, headers: Record<string, string> = {}) => {
      const url = `/files/managers/${garden}/artifacts/${name}`;
      const answer = await app.inject({ method: 'PUT', url, headers, payload: { content } });
      expect(answer.statusCode).toBe(200);
      return url;
    };
    expect(await is_closed(await put('mine.html', '<p>Beds</p>'))).toBe(false);
    const theirs = await put('page.html', '<p>Rows</p>', boss);
    expect(await is_closed(theirs)).toBe(true);
    expect((await part(theirs)).closed).toBe(true);
    expect(await is_closed(file_with(theirs))).toBe(false);
    // Code goes out as text.
    const script = await get(await put('own.js', 'let one', boss));
    expect(script.headers).toMatchObject({
      'content-type': expect.stringContaining('text/plain'),
      'x-content-type-options': 'nosniff',
    });
    // The Manager shows their file, and then changes it.
    const shown = await show(theirs, '<p>Packed rows</p>', garden, garden);
    expect(await is_closed(shown)).toBe(true);
    expect(await is_closed(await put('page.html', '<p>Rows and beds</p>'))).toBe(false);
    expect(await is_closed(shown)).toBe(true);
    // They write the page itself, or a text of a Ticket.
    expect(await is_closed(await show('artifacts/a.html', '<p>A</p>', garden, garden))).toBe(false);
    expect(await is_closed(await show('artifacts/a.html', '<p>B</p>', garden))).toBe(true);
    const html = '<!doctype html><html><body><p>Plan</p></body></html>';
    const kept = (id: string) =>
      database.read(
        (sql) =>
          sql.get<{ sha256: string }>('SELECT sha256 FROM ticket_filed_html WHERE ticket_id=?', [
            id,
          ])!.sha256,
      );
    for (const [principal, is] of [
      [CHIEF, true],
      [OWNER, false],
    ] as const) {
      const { id } = create(database, { brief: html, principal, settle_kickoff: false });
      worked('claude', { PLAN_ACTOR: 'ticket', PLAN_TICKET_ID: id });
      expect(await is_closed(`/files/tickets/${id}/filed/${kept(id)}/a.html`)).toBe(is);
    }
  } finally {
    await app.close();
  }
});

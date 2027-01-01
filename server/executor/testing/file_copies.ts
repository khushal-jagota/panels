/**
 * `staff file get` for a Worker, through machine code and with a direct call.
 * Risk: a copy differs from the served file, opens more than the Worker can read, or lets a page
 * that another agent wrote choose where the command writes or connects.
 */
import { createHash, randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { mkdir, readFile, readdir, stat, symlink, utimes, writeFile } from 'node:fs/promises';
import { createServer, type AddressInfo } from 'node:net';
import { dirname, join, relative } from 'node:path';
import { expect } from 'vitest';
import { ConversationMessageFiles } from '../../conversation/record/message_files.ts';
import { ConversationStore } from '../../conversation/record/data/store.ts';
import { AgentMessageEventPayload } from '../../conversation/events.ts';
import { MessageFile, text_message_content } from '../../conversation/message_content.ts';
import { handover } from '../../conversation/runtime/handover.ts';
import { issue_launch_token } from '../../agent_identity/data.ts';
import { create_commands } from '../../cli/commands.ts';
import { run as run_cli } from '../../cli/main.ts';
import { parse } from '../../cli/parser.ts';
import type { Database } from '../../core/database/contracts.ts';
import { run_file_command } from '../../files/cli/index.ts';
import { FILE_PART_BYTES, FILE_PART_QUERY } from '../../files/contracts.ts';
import { create } from '../../tests/ticket_fixture.ts';
import { RETENTION_SECONDS } from '../../ticket_workspaces/contracts.ts';
import { AgentGateway } from '../machine/ipc/gateway.ts';
import type { GatewayOptions } from '../machine/ipc/contracts.ts';
import type { MachineRunningChild } from '../machine/runner/contracts.ts';
import type { MachineHttpClient } from '../machine/transport/http.ts';
import type { ChildReference, LiveReadRequest } from '../wire.generated.ts';

/** The HTTP status of `agent_forbidden`. */
const FORBIDDEN = 400;
const digest = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');

export async function prove_file_copies(
  database: Database,
  db_path: string,
  client: MachineHttpClient,
  worker: { ticket_id: string; child: ChildReference; server_url: string },
) {
  const started = performance.now();
  const conversation = worker.child.conversation_id;
  const previous = database.write((sql) => {
    sql.run(
      "INSERT INTO conversations(conversation_id,backend_key,workspace_folder,access,created_at) VALUES (?,'codex','/','full',0)",
      [conversation],
    );
    const { conversation_id } = sql.get<{ conversation_id: string | null }>(
      'SELECT conversation_id FROM tickets WHERE id=?',
      [worker.ticket_id],
    )!;
    sql.run('UPDATE tickets SET conversation_id=? WHERE id=?', [conversation, worker.ticket_id]);
    return conversation_id;
  });
  const direct = {
    REGULAR_STAFF_SERVER_URL: worker.server_url,
    REGULAR_STAFF_LAUNCH_TOKEN: issue_launch_token(database, conversation),
  };
  const files = join(dirname(db_path), 'files');
  const machine = join(dirname(db_path), 'file-machine');
  const serve = async (path: string, bytes: Buffer | string) => {
    await mkdir(dirname(join(files, path)), { recursive: true });
    await writeFile(join(files, path), bytes);
  };
  /** Acts between two parts of one file. */
  let before_read: ((request: LiveReadRequest) => Promise<void>) | undefined;
  const gateway = new AgentGateway({
    connections: {} as GatewayOptions['connections'],
    runner: {
      authenticate: () =>
        ({ reference: worker.child, active_turn: null }) as unknown as MachineRunningChild,
    } as unknown as GatewayOptions['runner'],
    outbox: {} as GatewayOptions['outbox'],
    presence: {} as GatewayOptions['presence'],
    client: {
      async read(request, signal) {
        await before_read?.(request);
        return client.read(request, signal);
      },
    },
    request_exit() {},
    async settle_catalogs() {},
    on_failure(error) {
      throw error;
    },
  });
  let copies = 0;
  const get = async (
    link: string,
    environment: NodeJS.ProcessEnv,
    limits?: Parameters<typeof run_file_command>[1],
  ) => {
    const TMPDIR = join(machine, `scratch-${++copies}`);
    await mkdir(TMPDIR, { recursive: true });
    const env = { ...environment, TMPDIR, REGULAR_STAFF_TICKET_ID: worker.ticket_id };
    const args = ['file', 'get', link, '--json'];
    const stdin = async () => Buffer.alloc(0);
    const result = limits
      ? await run_file_command(
          { ...parse(args, create_commands, env), environment: env, stdin },
          limits,
        )
      : await run_cli(args, env, stdin);
    const written = (await readdir(TMPDIR, { recursive: true, withFileTypes: true }))
      .filter((entry) => !entry.isDirectory())
      .map((entry) => relative(TMPDIR, join(entry.parentPath, entry.name)))
      .map((path) => path.split('/').slice(1).join('/'))
      .sort();
    return { ...result, TMPDIR, written };
  };
  const through_machine = {
    REGULAR_STAFF_EXECUTOR_ROOT: machine,
    REGULAR_STAFF_EXECUTOR_CHILD_ID: worker.child.child_id,
    REGULAR_STAFF_EXECUTOR_CAPABILITY: 'fixture-capability',
  };
  const refused = async (link: string) => {
    const messages = [];
    for (const environment of [through_machine, direct]) {
      const result = await get(link, environment);
      expect({ code: result.exit_code, written: result.written }, link).toEqual({
        code: 1,
        written: [],
      });
      messages.push(JSON.parse(result.stderr).error);
    }
    expect(messages[0]).toEqual(messages[1]);
    // Each refusal names the agent that can help and the command that it needs.
    expect(messages[0].detail.help).toContain(
      `staff send-message --ticket ${worker.ticket_id} --file PATH`,
    );
    return messages[0].message as string;
  };
  // A page must not make the command connect anywhere else.
  let strangers = 0;
  const stranger = createServer((socket) => {
    strangers += 1;
    socket.destroy();
  });
  stranger.listen(0, '127.0.0.1');
  await once(stranger, 'listening');
  const elsewhere = `127.0.0.1:${(stranger.address() as AddressInfo).port}`;
  try {
    await gateway.start(join(machine, 'run', 'executor.sock'));
    database.write((sql) => {
      for (const id of ['m_current', 'm_next'])
        sql.run(
          "INSERT INTO managers(id,title,project_id,manager_backend,manager_model,created_at,updated_at) VALUES (?,?,'project_vylo','codex','sample-primary',0,0)",
          [id, id],
        );
      sql.run("UPDATE tickets SET manager_id='m_current' WHERE id=?", [worker.ticket_id]);
    });
    // A handover gives the agent a reference, so exercise its exact commands with both transports.
    const chatFiles = new ConversationMessageFiles(db_path);
    const saved = await chatFiles.keep(conversation, Buffer.from('Invented attachment'), {
      media_type: 'text/plain',
    });
    new ConversationStore(database, { integer_now: () => 100 }).append_events(conversation, [
      new AgentMessageEventPayload({
        content: [
          ...text_message_content('Invented chat detail'),
          new MessageFile({
            stored_file_id: saved.stored_file_id,
            media_type: 'text/plain',
            file_name: 'Outline.txt',
            byte_count: 19,
          }),
        ],
      }),
    ]);
    const note = database.read((sql) => handover(sql, conversation));
    const history = note.match(/staff api GET '([^']+)'/)![1];
    const link = note.match(/Outline\.txt\]\(([^)]+)\)/)![1];
    for (const source of [through_machine, direct]) {
      const read = await run_cli(['api', 'GET', history], source);
      expect(read.exit_code, read.stderr).toBe(0);
      expect(read.stdout).toContain('Invented chat detail');
      const file = await get(link, source);
      expect(file.exit_code, file.stderr).toBe(0);
      expect(await readFile(JSON.parse(file.stdout).path, 'utf8')).toBe('Invented attachment');
    }
    const other = create(database, { title: 'Reel design' });
    const site = `tickets/${other.id}/artifacts/site`;
    const page = Buffer.from(
      `<!doctype html><!-- <img src="comment.png"> --><link rel=stylesheet href="style.css?v=2">
       <img src="a.png"><img src='more/a.png'><video poster="caf%C3%A9.png" src="clip.webm"></video>
       <a href="next.html">Next</a><script>const x = '<img src="script.png">';</script>
       <img src="missing.png"><img src="../../../../../outside.txt"><img src="/etc/passwd">
       <img src="..%2f..%2f..%2foutside.txt"><img src="../../../${worker.ticket_id}/artifacts/x.png">
       <img src="http://${elsewhere}/a.png"><img src="//${elsewhere}/b.png">
       <img src="\\\\${elsewhere}\\c.png"><img src="file:///etc/passwd"><iframe src="/api/tickets"></iframe>
       <img src="more/"><img src="a\nNot copied: b.png"><img src="${'long/'.repeat(60)}x.png">
       <p>${'x'.repeat(3 * 1024 * 1024)}</p>`,
    );
    const served = new Map<string, Buffer>([
      [`${site}/index.html`, page],
      [`${site}/style.css`, Buffer.from(`@import "print.css"; a{background:url(more/b.png)}`)],
      [`${site}/print.css`, Buffer.from(`a{background:url("http://${elsewhere}/d.png")}`)],
      [`${site}/a.png`, randomBytes(4096)],
      [`${site}/more/a.png`, randomBytes(4096)],
      [`${site}/more/b.png`, Buffer.alloc(0)],
      [`${site}/café.png`, randomBytes(64)],
      [`${site}/clip.webm`, randomBytes(2 * FILE_PART_BYTES + 3)],
    ]);
    for (const [path, bytes] of served) await serve(path, bytes);
    await serve(`${site}/next.html`, 'next');
    // The page names this file of another owner. The Worker can read it, but not through the page.
    await serve(`tickets/${worker.ticket_id}/artifacts/x.png`, 'other owner');
    await writeFile(join(dirname(db_path), 'outside.txt'), 'outside');
    for (const environment of [through_machine, direct]) {
      const result = await get(`/files/${site}/index.html`, environment);
      expect(result.stderr).toBe('');
      const answer = JSON.parse(result.stdout);
      expect(result.written).toEqual([...served.keys()].sort());
      expect(answer.path.startsWith(result.TMPDIR)).toBe(true);
      const root = answer.path.slice(0, -`${site}/index.html`.length);
      for (const [path, bytes] of served)
        expect(digest(await readFile(join(root, path))), path).toBe(digest(bytes));
      expect(answer.not_copied.map((file: { link: string }) => file.link).sort()).toEqual(
        [
          'missing.png',
          '../../../../../outside.txt',
          '/etc/passwd',
          '..%2f..%2f..%2foutside.txt',
          `../../../${worker.ticket_id}/artifacts/x.png`,
          '/api/tickets',
          'more/',
          // Text of the page stays on one line and stays short.
          'a\\u{a}Not copied: b.png',
          'long/'.repeat(32) + '…',
        ].sort(),
      );
      const reason = (link: string) =>
        answer.not_copied.find((file: { link: string }) => file.link === link).reason;
      expect(reason('more/')).toBe('it names a folder, not a file');
      expect(reason('/etc/passwd')).toBe("outside the folder of the page's owner");
    }
    expect(strangers).toBe(0);

    // A folder that holds links to itself offers files without end. The limits stop the copy.
    const loop = `tickets/${other.id}/artifacts/loop`;
    await serve(
      `${loop}/index.html`,
      '<iframe src="a/index.html"></iframe><iframe src="b/index.html"></iframe><img src="big.png">',
    );
    await serve(`${loop}/big.png`, Buffer.alloc(2000));
    for (const name of ['a', 'b']) await symlink('.', join(files, loop, name));
    const limited = async (limits: { files: number; bytes: number; page_bytes: number }) => {
      const result = await get(`/files/${loop}/index.html`, through_machine, limits);
      return { written: result.written, ...JSON.parse(result.stdout) };
    };
    const few = await limited({ files: 6, bytes: 1e6, page_bytes: 1e6 });
    expect(few.written).toHaveLength(6);
    expect(few.not_copied_count).toBeGreaterThan(0);
    expect(few.not_copied[0].reason).toBe('one copy holds at most 6 files');
    const small = await limited({ files: 6, bytes: 1000, page_bytes: 1e6 });
    expect(small.written.filter((path: string) => path.endsWith('.png'))).toEqual([]);
    expect(small.not_copied[0]).toEqual({
      link: 'big.png',
      reason: 'it does not fit in the size limit of one copy',
    });
    expect(await limited({ files: 6, bytes: 1e6, page_bytes: 10 })).toMatchObject({
      written: [`${loop}/index.html`],
      not_copied: [
        { link: 'files that index.html names', reason: 'the page is too large to search' },
      ],
    });

    // One file changes between its parts, with its old size and time. A copy of it is never good.
    const changing = `${site}/changing.bin`;
    await serve(changing, Buffer.alloc(FILE_PART_BYTES + 1, 1));
    await serve(`${site}/three.html`, '<img src="changing.bin"><img src="a.png">');
    const { atime, mtime } = await stat(join(files, changing));
    before_read = async ({ path, params }) => {
      if (!path.endsWith('changing.bin') || params[FILE_PART_QUERY] === '0') return;
      await serve(changing, Buffer.alloc(FILE_PART_BYTES + 1, 2));
      await utimes(join(files, changing), atime, mtime);
    };
    const partial = await get(`/files/${site}/three.html`, through_machine);
    expect(partial.written).toEqual([`${site}/a.png`, `${site}/three.html`].sort());
    expect(JSON.parse(partial.stdout).not_copied).toEqual([
      { link: 'changing.bin', reason: 'it changed during the copy' },
    ]);
    const changed = await get(`/files/${changing}`, through_machine);
    expect(changed).toMatchObject({ exit_code: 1, written: [] });
    expect(changed.stderr).toContain('it changed during the copy');
    expect(await readdir(changed.TMPDIR)).toEqual([]);
    before_read = undefined;

    // A Worker opens the artifacts of its current Manager, by the link or by the server's path.
    const report = 'managers/m_current/artifacts/deep/report.md';
    await serve(report, 'report');
    for (const link of [`/files/${report}`, join(files, report).replace(files, '/x/data/files')]) {
      const result = await get(link, through_machine);
      expect(result.written, result.stderr).toEqual([report]);
    }
    for (const path of ['rules/a.md', 'logs/a.md', 'notes.md', 'reference/a.md'])
      await serve(`managers/m_current/${path}`, 'private');
    await serve('managers/m_next/artifacts/report.md', 'next');
    const artifacts = join(files, 'managers/m_current/artifacts');
    await symlink('../rules/a.md', join(artifacts, 'shortcut.md'));
    await symlink('../rules', join(artifacts, 'folder'));
    for (const path of [
      'm_current/rules/a.md',
      'm_current/logs/a.md',
      'm_current/notes.md',
      'm_current/reference/a.md',
      'm_next/artifacts/report.md',
    ])
      expect(await refused(`/files/managers/${path}`)).toContain('You have no access');
    for (const path of ['shortcut.md', 'folder/a.md'])
      expect(await refused(`/files/managers/m_current/artifacts/${path}`)).toContain('No file');
    for (const path of ['../rules/a.md', '%2e%2e/rules/a.md', '..%2frules/a.md', '%252e%252e/a.md'])
      expect(await refused(`/files/managers/m_current/artifacts/${path}`)).toContain(
        'does not serve',
      );
    // The command checks a link first. The server must refuse the same names by itself.
    for (const path of [
      'rules/a.md',
      'artifacts/../rules/a.md',
      'artifacts/%2e%2e/rules/a.md',
      'artifacts/..%2frules/a.md',
      'artifacts/shortcut.md',
      'artifacts%2f..%2frules%2fa.md',
    ])
      for (const suffix of ['', `?${FILE_PART_QUERY}=0`])
        await expect(
          client.read({
            child: worker.child,
            path: `/files/managers/m_current/${path}${suffix}`,
            params: {},
          }),
          path,
        ).resolves.toMatchObject({ error: expect.anything() });
    // Each other door to the same files gives the same answers, also under a replaced Manager ID.
    database.write((sql) =>
      sql.run(
        "INSERT INTO manager_id_replacements(legacy_id,manager_id) VALUES ('si_old','m_current')",
      ),
    );
    const call = (method: string, path: string, headers: Record<string, string> = {}) =>
      fetch(worker.server_url + path, {
        method,
        headers: { authorization: `Bearer ${direct.REGULAR_STAFF_LAUNCH_TOKEN}`, ...headers },
        ...(method === 'PUT' ? { body: '{"content":"changed"}' } : {}),
      });
    for (const id of ['m_current', 'si_old'])
      for (const family of ['managers', 'sprint-items', 'chat-previews/managers']) {
        const folder = `/files/${family}/${id}`;
        for (const [method, headers] of [
          ['GET', {}],
          ['HEAD', {}],
          ['GET', { range: 'bytes=0-3' }],
        ] as const) {
          const status = async (path: string) =>
            (await call(method, `${folder}/${path}`, headers)).status;
          expect(await status('rules/a.md'), `${method} ${folder}`).toBe(FORBIDDEN);
          expect(await status('artifacts/shortcut.md'), `${method} ${folder}`).toBe(404);
        }
      }
    expect(
      await (await call('GET', '/files/managers/si_old/artifacts/deep/report.md')).text(),
    ).toBe('report');
    const refusal = await call('GET', '/files/managers/si_old/rules/a.md');
    expect(await refusal.json()).toMatchObject({ error: { code: 'agent_forbidden' } });
    const range = await call('GET', `/files/${report}`, { range: 'bytes=0-2' });
    expect([range.status, await range.text()]).toEqual([206, 'rep']);
    // An ordinary query of a page still opens the page.
    expect(await (await call('GET', `/files/${report}?part=2`)).text()).toBe('report');
    // A Worker reads these artifacts and changes nothing in them.
    for (const id of ['m_current', 'si_old'])
      for (const path of ['deep/report.md', 'new.md']) {
        const url = `/files/managers/${id}/artifacts/${path}`;
        const write = await call('PUT', url, { 'content-type': 'application/json' });
        expect(await write.json()).toMatchObject({ error: { code: 'agent_forbidden' } });
        const removal = await call('DELETE', url);
        expect(await removal.json()).toMatchObject({ error: { code: 'agent_forbidden' } });
      }
    expect(await readFile(join(files, report), 'utf8')).toBe('report');
    expect(await readdir(artifacts)).not.toContain('new.md');

    database.write((sql) =>
      sql.run("UPDATE tickets SET manager_id='m_next' WHERE id=?", [worker.ticket_id]),
    );
    expect(await refused(`/files/${report}`)).toContain('You have no access');
    expect(
      (await get('/files/managers/m_next/artifacts/report.md', through_machine)).exit_code,
    ).toBe(0);

    // A missing file says why it is missing.
    expect(await refused('/home/wren/project/notes.md')).toContain('does not serve');
    expect(await refused(`/files/${site}/none.png`)).toContain('No file exists');
    expect(await refused(`/files/${site}`)).toContain('No file exists');
    expect(await refused('/files/tickets/t_never000/artifacts/a.md')).toContain('was deleted');
    database.write((sql) =>
      sql.run('UPDATE tickets SET done_at=? WHERE id=?', [
        Math.floor(Date.now() / 1000) - RETENTION_SECONDS,
        other.id,
      ]),
    );
    expect(await refused(`/files/${site}/none.png`)).toMatch(
      /is gone\. The Ticket "Reel design" ended on \d{4}-\d\d-\d\d, .* seven days/,
    );
  } finally {
    await gateway.stop({ deadline: performance.now() / 1000 + 5 });
    stranger.close();
    database.write((sql) =>
      sql.run('UPDATE tickets SET conversation_id=? WHERE id=?', [previous, worker.ticket_id]),
    );
    console.info('FILE_COPY_BOUNDARY', { total_ms: performance.now() - started, extra_hosts: 0 });
  }
}

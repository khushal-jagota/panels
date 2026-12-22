/**
 * `panels file get` for a Worker, through machine code and with a direct call.
 * Risk: a copy differs from the served file, opens more than the Worker can read, or lets a page
 * that another agent wrote choose where the command writes or connects.
 */
import { createHash, randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { mkdir, readFile, readdir, symlink, writeFile } from 'node:fs/promises';
import { createServer, type AddressInfo } from 'node:net';
import { dirname, join, relative } from 'node:path';
import { expect } from 'vitest';
import { issue_launch_token } from '../../agent_identity/data.ts';
import { run as run_cli } from '../../cli/main.ts';
import type { Database } from '../../core/database/contracts.ts';
import { create } from '../../tests/ticket_fixture.ts';
import { RETENTION_SECONDS } from '../../ticket_workspaces/contracts.ts';
import { AgentGateway } from '../machine/ipc/gateway.ts';
import type { GatewayOptions } from '../machine/ipc/contracts.ts';
import type { MachineRunningChild } from '../machine/runner/contracts.ts';
import type { MachineHttpClient } from '../machine/transport/http.ts';
import type { ChildReference } from '../wire.generated.ts';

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
    PLAN_SERVER_URL: worker.server_url,
    PLAN_LAUNCH_TOKEN: issue_launch_token(database, conversation),
  };
  const files = join(dirname(db_path), 'files');
  const machine = join(dirname(db_path), 'file-machine');
  const serve = async (path: string, bytes: Buffer | string) => {
    await mkdir(dirname(join(files, path)), { recursive: true });
    await writeFile(join(files, path), bytes);
  };
  const gateway = new AgentGateway({
    runner: {
      authenticate: () =>
        ({ reference: worker.child, active_turn: null }) as unknown as MachineRunningChild,
    } as unknown as GatewayOptions['runner'],
    outbox: {} as GatewayOptions['outbox'],
    presence: {} as GatewayOptions['presence'],
    client,
    request_exit() {},
    async settle_catalogs() {},
    on_failure(error) {
      throw error;
    },
  });
  let copies = 0;
  const get = async (link: string, environment: NodeJS.ProcessEnv) => {
    const TMPDIR = join(machine, `scratch-${++copies}`);
    await mkdir(TMPDIR, { recursive: true });
    const result = await run_cli(
      ['file', 'get', link, '--json'],
      { ...environment, TMPDIR, PLAN_TICKET_ID: worker.ticket_id },
      async () => Buffer.alloc(0),
    );
    const written = (await readdir(TMPDIR, { recursive: true, withFileTypes: true }))
      .filter((entry) => !entry.isDirectory())
      .map((entry) => relative(TMPDIR, join(entry.parentPath, entry.name)))
      .map((path) => path.split('/').slice(1).join('/'))
      .sort();
    return { ...result, TMPDIR, written };
  };
  const through_machine = {
    PLAN_EXECUTOR_ROOT: machine,
    PLAN_EXECUTOR_CHILD_ID: worker.child.child_id,
    PLAN_EXECUTOR_CAPABILITY: 'fixture-capability',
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
      `panels send-message --ticket ${worker.ticket_id} --file PATH`,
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
      sql.run("UPDATE tickets SET manager_kind='manager',manager_id='m_current' WHERE id=?", [
        worker.ticket_id,
      ]);
    });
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
      [`${site}/clip.webm`, randomBytes(5 * 1024 * 1024 + 3)],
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
        ].sort(),
      );
    }
    expect(strangers).toBe(0);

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
      for (const suffix of ['', '?part=0'])
        await expect(
          client.read({
            child: worker.child,
            path: `/files/managers/m_current/${path}${suffix}`,
            params: {},
          }),
          path,
        ).resolves.toMatchObject({ error: expect.anything() });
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
    expect(await refused('/files/tickets/t_never/artifacts/a.md')).toContain('was deleted');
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

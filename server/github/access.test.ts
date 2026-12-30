/**
 * Gap: the relay tests prove the bytes. Here is what the home decides for one request: which account,
 * what the permission module is asked, and that a Ticket without a sign-in waits and goes on.
 */
import { Readable } from 'node:stream';
import { expect, test, vi } from 'vitest';
import { create as create_ticket, fixture, manager } from '../tests/ticket_fixture.ts';
import type { RequestContext } from '../core/contracts.ts';
import type { Database } from '../core/database/contracts.ts';
import type { Acted, Caller, ProgramAction, ProgramAnswer } from '../connections/contracts.ts';
import type { UpdateProjectBody } from '../projects/contracts.ts';
import { updateProject } from '../projects/data/index.ts';
import { insert_cloud_computer } from '../cloud/data.ts';
import { supervisor_agent_key } from '../managers/supervisors.ts';
import { record_ticket_integrity } from '../tickets/core/integrity.ts';
import { HOME_MACHINE_ID, ORIGINAL_MAC_MACHINE_ID } from '../execution_identity.ts';
import { delete_account } from '../connections/accounts/data.ts';
import { HomeGitHubAccess } from './access.ts';
import type { GitHubAccessRuntime, GitHubCaller } from './access.ts';
import { branch_heads } from './branches.ts';
import { stored_zip } from '../tests/stored_zip.ts';
import { preview_import } from '../skills/import_skill.ts';
import { GitHubClient } from './client.ts';
import { HomeGitHub } from './compose.ts';
import * as data from './data.ts';
import { create_project_together } from './projects.ts';
import { judge } from './logic/request.ts';
import type { RelayRequest } from './relay/contracts.ts';
import type { Refusal, RelayHandler, RelayOutput } from './relay/home.ts';

const AGENT: RequestContext = { principal: { kind: 'chief', id: 'chief' }, conversationId: 'talk' };
const agent: GitHubCaller = { ctx: AGENT, ticket_id: null };
const itself: GitHubCaller = { ctx: null, ticket_id: null };

function account(db: Database, account_id: string, name: string, state = 'active', at = 1): void {
  db.write((tx) =>
    tx.run(
      `INSERT INTO connection_accounts(account_id,service,service_name,connector_service,name,auth_type,permission,state,created_at,updated_at)
      VALUES(?,'github','GitHub','github',?,'short_code','none',?,?,?)`,
      [account_id, name, state, at, at],
    ),
  );
}
const api = (method: string, path: string, body: unknown = null, named: string | null = null) => ({
  request: {
    child: null,
    command_run: null,
    account: named,
    host: 'api.github.com',
    method,
    path,
    headers: [],
  } satisfies RelayRequest,
  body: body === null ? Buffer.alloc(0) : Buffer.from(JSON.stringify(body)),
});
const clone = (repository: string) => ({
  request: {
    ...api('GET', `/${repository}.git/info/refs?service=git-upload-pack`).request,
    host: 'github.com',
  },
  body: null,
});

/** What the program hears, and with which login the request went to GitHub. */
interface Heard {
  readonly refusal: Refusal | null;
  readonly authorization: string | null | undefined;
}
type Asked = ProgramAction & { ctx: Caller };
function start(answer: (request: Asked) => ProgramAnswer<never> | null = () => null) {
  const db = fixture();
  const asked: Asked[] = [];
  const sign_ins: unknown[] = [];
  /** `account repository` pairs that GitHub opens, and those that it lets push. */
  const opens = new Map<string, { push: boolean }>();
  let heard: Heard | undefined;
  /** What GitHub answers to the next request. */
  let status = 200;
  const call = vi.fn<GitHubClient['call']>();
  const download_archive = vi.fn<GitHubClient['download_archive']>();
  const runtime = {
    client: {
      call,
      download_archive,
      access: async (login: string, repository: string) =>
        opens.get(`${login} ${repository.toLowerCase()}`) ?? null,
      repository_of_id: async (_login: string, id: string) =>
        id === '12' ? 'acorn-books/shop' : null,
      repository_of_nodes: async () => 'acorn-books/shop',
      repositories: async (login: string) => [
        { full_name: `${login}/shop`, default_branch: 'main' },
      ],
      commit_author: GitHubClient.prototype.commit_author,
      json: async (login: string) => ({ id: 7, login, email: 'real@example.com' }),
      branch_heads: async (login: string) => new Map([['ticket/one', login]]),
    },
    relay: {
      serve: async (
        request: RelayRequest,
        _source: Readable,
        _output: RelayOutput,
        handle: RelayHandler,
      ) => {
        let authorization: string | null | undefined;
        const refusal = await handle(
          request,
          judge(request, current_body),
          current_body,
          async (login) => {
            authorization = login;
            return { status, pass_on: async () => {} };
          },
        );
        heard = { refusal, authorization };
      },
    },
    connections: {
      // Each login that GitHub refuses is dead here. The test of Connections has the other case.
      use: async <T>(
        ctx: Caller | null,
        action: ProgramAction,
        act: (login: string) => Promise<Acted<T>>,
      ): Promise<ProgramAnswer<T>> => {
        if (ctx) asked.push({ ctx, ...action });
        const other = ctx && answer({ ctx, ...action });
        if (other) return other;
        const acted = await act(action.account_id);
        if (acted.signed_in) return { state: 'done', value: acted.value };
        db.write((tx) =>
          tx.run("UPDATE connection_accounts SET state='signed_out' WHERE account_id=?", [
            action.account_id,
          ]),
        );
        return { state: 'signed_out', message: 'GitHub is signed out.' };
      },
      ask_for_sign_in: async (_ctx: unknown, ...request: unknown[]) => {
        sign_ins.push(request);
        return 'GitHub is signed out, and the User has the request in the chat.';
      },
    },
  } as unknown as GitHubAccessRuntime;
  const access = new HomeGitHubAccess(db, runtime);
  let current_body: Buffer | null = null;
  const decide = async (
    caller: GitHubCaller,
    { request, body }: { request: RelayRequest; body: Buffer | null },
    github = 200,
  ): Promise<Heard> => {
    current_body = body;
    status = github;
    await access.serve(caller, request, Readable.from([]), {} as RelayOutput);
    return heard!;
  };
  const login = async (...args: Parameters<typeof decide>) => {
    const made = await decide(...args);
    if (made.refusal) return made.refusal.message;
    return made.authorization?.replace(/^\w+ /, '') ?? null;
  };
  return { db, access, asked, sign_ins, opens, decide, login, call, download_archive };
}

test('the account follows the repository, then access, then the Project, and a named account wins', async () => {
  const { db, access, asked, login, opens, call, download_archive } = start();
  const link = 'https://github.com/acorn-books/shop/blob/main/notes/SKILL.md';
  const text = '---\nname: notes\ndescription: Write notes\n---\nRead the agenda.';
  const archive = stored_zip(
    {
      'shop-main/notes/SKILL.md': text,
      'shop-main/notes/run.sh': 'echo notes',
      'shop-main/notes/link': 'outside',
      'shop-main/other/SKILL.md': text,
    },
    { 'shop-main/notes/run.sh': 0o100755, 'shop-main/notes/link': 0o120777 },
  );
  const signed = 'https://codeload.github.com/acorn-books/shop/legacy.zip/main?token=invented';
  call.mockImplementation(async (login) =>
    login === 'two'
      ? { status: 302, text: '', headers: { location: signed } }
      : { status: 404, text: '', headers: {} },
  );
  download_archive.mockImplementation(async (location) =>
    location === signed
      ? { status: 200, bytes: archive, headers: {} }
      : { status: 404, bytes: Buffer.alloc(0), headers: {} },
  );
  const preview = () => preview_import(db, access, { link });
  await expect(preview()).rejects.toThrow('connect a GitHub account');
  expect(call).not.toHaveBeenCalled();
  download_archive.mockClear();
  account(db, 'one', 'mira', 'active', 1);
  account(db, 'two', 'sam', 'active', 2);
  expect(await login(agent, api('GET', '/user'))).toBe('one');
  // Both can read public code. Only the second can push there.
  opens.set('one acorn-books/site', { push: false }).set('two acorn-books/site', { push: true });
  expect(await login(agent, api('GET', '/repos/acorn-books/site'))).toBe('two');
  opens.set('one acorn-books/shop', { push: false }).set('two acorn-books/shop', { push: true });
  const ticket = create_ticket(db);
  const change_shop = (project_id: string, body: UpdateProjectBody) =>
    db.write((tx) => updateProject(tx, project_id, body, 1));
  const repository_url = 'https://github.com/Acorn-Books/Shop.git';
  change_shop('project_other', { repository_url });
  db.write((tx) => tx.run("UPDATE tickets SET project_id='project_other' WHERE id=?", [ticket.id]));
  expect(await login(agent, api('POST', '/repos/acorn-books/shop/issues', { title: 'x' }))).toBe(
    'two',
  );
  expect(await login(agent, api('PUT', '/repositories/12/pulls/7/merge'))).toBe('two');
  expect(asked.at(-1)).toMatchObject({
    tools: ['merge_pull_request'],
    input: { repository: 'acorn-books/shop' },
  });
  const comment = {
    query: 'mutation{addComment(input:$i){id}}',
    variables: { i: { subjectId: 'I_kwDOabc123' } },
  };
  expect(await login(agent, api('POST', '/graphql', comment))).toBe('two');
  expect(await login(agent, api('GET', '/repos/acorn-books/shop', null, 'Mira'))).toBe('one');
  expect(await login(agent, api('GET', '/user', null, 'nobody'))).toContain(
    'no GitHub account nobody',
  );

  const worker: GitHubCaller = {
    ctx: { principal: { kind: 'ticket', id: ticket.id }, conversationId: 'w' },
    ticket_id: ticket.id,
  };
  expect(await login(worker, api('GET', '/user'))).toBe('two');
  // A cloud computer commits as the account of its work.
  const machine_id = db.write((tx) => insert_cloud_computer(tx, null, 1));
  const author = () => access.commit_author(machine_id);
  expect((await author())?.name).toBe('one');
  const manager_id = manager(db, 'Shop');
  db.write((tx) => {
    tx.run('INSERT INTO agents(agent_key,machine_id) VALUES(?,?)', [
      supervisor_agent_key({ kind: 'manager', id: manager_id }),
      machine_id,
    ]);
    tx.run("UPDATE managers SET project_id='project_other' WHERE id=?", [manager_id]);
  });
  expect((await author())?.name).toBe('two');
  db.write((tx) => tx.run('UPDATE tickets SET machine_id=? WHERE id=?', [machine_id, ticket.id]));
  expect(await author()).toEqual({ name: 'two', email: '7+two@users.noreply.github.com' });
  // The first use saved the account on the row. Another Project can keep another account.
  const kept = (project_id: string) =>
    db.read((sql) => data.account_of_repository(sql, 'acorn-books/shop', project_id));
  change_shop('project_vylo', { repository_url, github_account_id: 'one' });
  expect(['project_other', 'project_vylo'].map(kept)).toEqual(['two', 'one']);
  db.write((tx) =>
    tx.run('UPDATE tickets SET machine_id=? WHERE id=?', [HOME_MACHINE_ID, ticket.id]),
  );
  for (const [project_id, name] of [
    ['project_other', 'two'],
    ['project_vylo', 'one'],
  ]) {
    db.write((tx) =>
      tx.run('UPDATE managers SET project_id=? WHERE id=?', [project_id!, manager_id]),
    );
    expect((await author())?.name).toBe(name);
  }
  db.write((tx) => tx.run('UPDATE tickets SET machine_id=? WHERE id=?', [machine_id, ticket.id]));
  expect(await login(worker, api('GET', '/repos/acorn-books/shop'))).toBe('two');
  // Another address of the main repository can need another account.
  change_shop('project_vylo', { repository_url: 'https://github.com/acorn-books/site.git' });
  expect(
    db.read((sql) => data.account_of_repository(sql, 'acorn-books/site', 'project_vylo')),
  ).toBeNull();
  // The home reads the branches of a lost machine in the same way, and never with another login.
  const heads = () => access.branch_heads('acorn-books/shop', ['ticket/']);
  expect(await heads()).toEqual(new Map([['ticket/one', 'two']]));
  // A private skill must use the same account as the branch reader and stay in the chosen folder.
  expect(await preview()).toMatchObject([
    { text, skipped: ['link (link)'], attachments: [{ path: 'run.sh', executable: true }] },
  ]);
  expect(call.mock.calls).toEqual([['two', { path: '/repos/acorn-books/shop/zipball/main' }]]);
  expect(download_archive.mock.calls).toEqual([[signed]]);
  // The parts that have only the database reach the same reader.
  new HomeGitHub({ child_processes: {} as never, home_machine: () => null }).connect(
    db,
    {} as never,
  );
  const reader = vi.spyOn(HomeGitHubAccess.prototype, 'branch_heads');
  await branch_heads(db, 'acorn-books/shop', ['ticket/']);
  expect(reader).toHaveBeenCalledOnce();
  reader.mockRestore();
  // The account of a repository counts also when it is signed out. No other person acts there.
  db.write((tx) =>
    tx.run("UPDATE connection_accounts SET state='signed_out' WHERE account_id='two'"),
  );
  expect(
    await login(agent, api('POST', '/repos/acorn-books/shop/issues', { title: 'x' })),
  ).toContain('signed out');
  expect(await heads()).toBeNull();
  await expect(preview()).rejects.toThrow('connect a GitHub account');
  expect(await author()).toBeNull();
});

test('the permission module gets the action, and its answer reaches the program', async () => {
  let next: ProgramAnswer<never> | null = null;
  let only_for: string | null = null;
  const { db, access, asked, decide, login } = start(({ account_id }) =>
    only_for === null || only_for === account_id ? next : null,
  );
  account(db, 'one', 'mira');
  await decide(
    agent,
    api('PUT', '/repos/acorn-books/shop/pulls/7/merge', { merge_method: 'squash' }),
  );
  expect(asked.at(-1)).toMatchObject({
    ctx: AGENT,
    account_id: 'one',
    tools: ['merge_pull_request'],
    input: { method: 'PUT', body: { merge_method: 'squash' } },
    after_allow: 'home_does_it',
  });
  const [zero, commit] = ['0'.repeat(40), 'a'.repeat(40)];
  const line = `${zero} ${commit} refs/heads/fix\0report-status\n`;
  const push = {
    request: {
      ...clone('acorn-books/shop').request,
      method: 'POST',
      path: '/acorn-books/shop.git/git-receive-pack',
    },
    body: Buffer.from(`${(line.length + 4).toString(16).padStart(4, '0')}${line}0000`),
  };
  next = { state: 'waiting', card_id: 'card-1' };
  expect(await login(agent, push)).toContain('card-1');
  expect(asked.at(-1)).toMatchObject({
    tools: ['push_with_git'],
    input: {
      repository: 'acorn-books/shop',
      changes: [{ ref: 'refs/heads/fix', before: null, after: commit }],
    },
    after_allow: 'agent_repeats_it',
  });
  next = { state: 'blocked', reason: 'Merge is off.' };
  expect(await decide(agent, push)).toEqual({
    refusal: { status: 403, message: 'Regular Staff: Merge is off.' },
    authorization: undefined,
  });
  // Its own checkout reads without an ask, and it can change nothing.
  const count = asked.length;
  expect(await login(itself, clone('acorn-books/shop'))).toBe(
    Buffer.from('x-access-token:one').toString('base64'),
  );
  expect(await login(itself, push)).toContain('only an agent');
  // The list of names needs the permission of each account when an agent asks, and not for the User.
  account(db, 'two', 'sam', 'active', 2);
  expect((await access.repositories(null)).repositories).toHaveLength(2);
  expect(asked).toHaveLength(count);
  await expect(access.repositories(AGENT)).rejects.toThrow('mira: Merge is off.');
  only_for = 'two';
  expect(await access.repositories(AGENT)).toMatchObject({
    repositories: [{ full_name: 'one/shop', account_id: 'one' }],
    not_listed: ['sam: Merge is off.'],
  });
  expect(asked.at(-1)).toMatchObject({ ctx: AGENT, tools: ['read_with_git_and_gh'] });
});

test('a Ticket waits for the GitHub sign-in or a machine update, and goes on after it', async () => {
  const { db, decide, sign_ins, login, opens } = start();
  const ticket = create_ticket(db);
  db.write((tx) => tx.run("UPDATE tickets SET project_id='project_other' WHERE id=?", [ticket.id]));
  const blocker = () => db.read((sql) => data.github_blocker(sql, ticket.id, HOME_MACHINE_ID));
  const relay = (on: boolean) =>
    db.write((tx) =>
      tx.run(
        "UPDATE machine_presence SET lease_json=json_set(lease_json,'$.github_relay',json(?)) WHERE machine_id=?",
        [String(on), HOME_MACHINE_ID],
      ),
    );
  relay(false);
  expect(blocker()).toBeNull();
  const repository_url = 'https://github.com/acorn-books/shop.git';
  db.write((tx) => updateProject(tx, 'project_other', { repository_url }, 1));
  expect(blocker()).toContain('needs an update');
  relay(true);
  expect(blocker()).toBeNull();
  account(db, 'one', 'mira', 'signed_out');
  // Public code opens. GitHub hides private code, and only then does the Ticket wait.
  expect(await decide(itself, clone('acorn-books/shop'))).toEqual({
    refusal: null,
    authorization: null,
  });
  expect(blocker()).toBeNull();
  const hidden = await decide(itself, clone('acorn-books/shop'), 401);
  expect(hidden.refusal?.message).toContain('GitHub is not connected.');
  expect(blocker()).toContain('Waiting for a sign-in to GitHub');
  expect(await login(agent, api('POST', '/repos/acorn-books/shop/issues', {}))).toContain(
    'request in the chat',
  );
  expect(sign_ins).toEqual([['github', 'To work with acorn-books/shop', 'one']]);
  db.write((tx) => tx.run("UPDATE connection_accounts SET state='active'"));
  expect(blocker()).toBeNull();
  // GitHub ended the login later: the same Ticket waits again.
  const ended = await decide(itself, clone('acorn-books/shop'), 401);
  expect(ended.refusal?.message).toContain('GitHub is not connected.');
  expect(blocker()).toContain('Waiting for a sign-in to GitHub');
  // After a disconnect, the next sign-in is a new account, and the same work goes on with it.
  db.write((tx) => delete_account(tx, 'one'));
  account(db, 'next', 'mira');
  opens.set('next acorn-books/shop', { push: true });
  expect(await login(agent, clone('acorn-books/shop'))).toBe(
    Buffer.from('x-access-token:next').toString('base64'),
  );

  await two_accounts_in_one_ticket();
});

/** Each checkout uses the account of its own repository, and the wait names the one it misses. */
async function two_accounts_in_one_ticket(): Promise<void> {
  const { db, decide, login } = start();
  account(db, 'one', 'mira', 'active', 1);
  account(db, 'two', 'sam', 'active', 2);
  const chosen = [
    { full_name: 'acorn-books/shop', default_branch: 'main', account_id: 'one' },
    { full_name: 'sam-lab/engine', default_branch: 'main', account_id: 'two' },
  ];
  const { id } = db.write((tx) => create_project_together(tx, 'Shop', chosen, 1));
  const ticket = create_ticket(db, { project_id: id });
  const blocker = () => db.read((sql) => data.github_blocker(sql, ticket.id, HOME_MACHINE_ID));
  const basic = (name: string) => Buffer.from(`x-access-token:${name}`).toString('base64');
  expect(await login(itself, clone('acorn-books/shop'))).toBe(basic('one'));
  expect(await login(itself, clone('sam-lab/engine'))).toBe(basic('two'));
  // The login of Sam ends at GitHub. The account of Mira must not take its place.
  const ended = await decide(itself, clone('sam-lab/engine'), 401);
  expect(ended.refusal?.message).toContain('sam-lab/engine');
  expect(await login(itself, clone('sam-lab/engine'))).toBeNull();
  expect(blocker()).toBe('Waiting for a sign-in to GitHub, to get sam-lab/engine');
  expect(await login(itself, clone('acorn-books/shop'))).toBe(basic('one'));
  db.write((tx) => tx.run("UPDATE connection_accounts SET state='active'"));
  expect(blocker()).toBeNull();

  // Checking only the count can miss a machine copy that drops one Worker and adds another.
  check_machine_copy(db, ticket.id);
}

function check_machine_copy(db: Database, open: string): void {
  const empty = create_ticket(db).id;
  const retired = create_ticket(db).id;
  const done = create_ticket(db).id;
  db.write((tx) => {
    tx.run("UPDATE tickets SET stage='done',workflow_json='{}' WHERE id=?", [empty]);
    tx.run("UPDATE tickets SET stage='retired',workflow_json=? WHERE id=?", [
      JSON.stringify({ stages: [{ id: 'retired', is_terminal: true }] }),
      retired,
    ]);
    tx.run(
      "UPDATE tickets SET stage='done',stage_reviewers='{}',ceiling='done',done_at=NULL WHERE id=?",
      [done],
    );
  });
  const original = () => db.read((sql) => data.facts_for_machine(sql, HOME_MACHINE_ID));
  const audited = () => db.read((sql) => data.facts_after_ticket_audit(sql, HOME_MACHINE_ID));
  const before = original();
  expect(Object.keys(before.tickets)).toEqual([empty, open].sort());
  expect(before.tickets[open]?.repository).toBe('acorn-books/shop');
  const issues = db.write((tx) => record_ticket_integrity(tx, 1));
  expect(issues.map((issue) => issue.detail.ticket_id).sort()).toEqual([empty, retired].sort());
  const after = audited();
  expect(Object.keys(after.tickets)).toEqual(Object.keys(before.tickets));
  expect(after).toEqual(before);
  db.write((tx) => tx.run("UPDATE tickets SET workflow_json='{' WHERE id=?", [retired]));
  expect(original).toThrow(/malformed JSON/);
  expect(audited).toThrow(/malformed JSON/);
  expect(
    db.read((sql) => data.facts_after_ticket_audit(sql, ORIGINAL_MAC_MACHINE_ID)).tickets,
  ).toEqual({});
}

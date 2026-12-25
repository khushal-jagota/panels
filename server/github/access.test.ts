/**
 * Gap: the relay tests prove the bytes. Here is what the home decides for one request: which account,
 * what the permission module is asked, and that a Ticket without a sign-in waits and goes on.
 */
import { Readable } from 'node:stream';
import type { ServerResponse } from 'node:http';
import { expect, test } from 'vitest';
import { create as create_ticket, fixture } from '../tests/ticket_fixture.ts';
import type { RequestContext } from '../core/contracts.ts';
import type { Database } from '../core/database/contracts.ts';
import type { PermissionAnswer, Permit, Question } from '../connections/permissions/index.ts';
import type { UpdateProjectBody } from '../projects/contracts.ts';
import { updateProject } from '../projects/data/index.ts';
import { HOME_MACHINE_ID } from '../execution_identity.ts';
import { HomeGitHubAccess } from './access.ts';
import type { GitHubAccessRuntime, GitHubCaller } from './access.ts';
import * as data from './data.ts';
import { create_project_together } from './projects.ts';
import { judge } from './logic/request.ts';
import type { RelayRequest } from './relay/contracts.ts';
import type { RelayCheck, RelayDecision } from './relay/home.ts';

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

function start(answer: (request: Question) => PermissionAnswer | null = () => null) {
  const db = fixture();
  const asked: Question[] = [];
  const sign_ins: unknown[] = [];
  /** `account repository` pairs that GitHub opens, and those that it lets push. */
  const opens = new Map<string, { push: boolean }>();
  const permit = (account_id: string) => ({ account_id }) as unknown as Permit;
  const login_for = (value: Permit) => (value as unknown as { account_id: string }).account_id;
  let decision: RelayDecision | undefined;
  const runtime = {
    database: db,
    client: {
      access: async (login: string, repository: string) =>
        opens.get(`${login} ${repository.toLowerCase()}`) ?? null,
      repository_of_id: async (_login: string, id: string) =>
        id === '12' ? 'acorn-books/shop' : null,
      repository_of_nodes: async () => 'acorn-books/shop',
      login_works: async () => false,
    },
    relay: {
      serve: async (
        request: RelayRequest,
        _source: Readable,
        _response: ServerResponse,
        check: RelayCheck,
      ) => {
        decision = await check(judge(request, current_body), current_body);
      },
    },
    permissions: {
      ask: async (request: Question) => {
        asked.push(request);
        return answer(request) ?? { state: 'run', permit: permit(request.account_id) };
      },
      for_regular_staff: async (id: string) => permit(id),
    },
    accounts: {
      program_login_for: login_for,
      mark_signed_out: (id: string) =>
        db.write((tx) =>
          tx.run("UPDATE connection_accounts SET state='signed_out' WHERE account_id=?", [id]),
        ),
      request_sign_in: async (...request: unknown[]) => void sign_ins.push(request.slice(1)),
    },
  } as unknown as GitHubAccessRuntime;
  const access = new HomeGitHubAccess(runtime);
  let current_body: Buffer | null = null;
  const decide = async (
    caller: GitHubCaller,
    { request, body }: { request: RelayRequest; body: Buffer | null },
  ): Promise<RelayDecision> => {
    current_body = body;
    await access.serve(caller, request, Readable.from([]), {} as ServerResponse, {});
    return decision!;
  };
  const login = async (...args: Parameters<typeof decide>) => {
    const made = await decide(...args);
    if (made.state !== 'run') return made.message;
    return made.authorization?.replace(/^\w+ /, '') ?? null;
  };
  return { db, asked, sign_ins, opens, decide, login };
}

test('the account follows the repository, then access, then the Project, and a named account wins', async () => {
  const { db, asked, login, opens } = start();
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
    actions: ['merge_pull_request'],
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
  // The first use saved the account on the row. Another Project can keep another account.
  const kept = (project_id: string) =>
    db.read((sql) => data.account_of_repository(sql, 'acorn-books/shop', project_id));
  change_shop('project_vylo', { repository_url, github_account_id: 'one' });
  expect(['project_other', 'project_vylo'].map(kept)).toEqual(['two', 'one']);
  expect(await login(worker, api('GET', '/repos/acorn-books/shop'))).toBe('two');
  // Another address of the main repository can need another account.
  change_shop('project_vylo', { repository_url: 'https://github.com/acorn-books/site.git' });
  expect(
    db.read((sql) => data.account_of_repository(sql, 'acorn-books/site', 'project_vylo')),
  ).toBeNull();
  // The account of a repository counts also when it is signed out. No other person acts there.
  db.write((tx) =>
    tx.run("UPDATE connection_accounts SET state='signed_out' WHERE account_id='two'"),
  );
  expect(
    await login(agent, api('POST', '/repos/acorn-books/shop/issues', { title: 'x' })),
  ).toContain('signed out');
});

test('the permission module gets the action, and its answer reaches the program', async () => {
  let next: PermissionAnswer | null = null;
  const { db, asked, decide, login } = start(() => next);
  account(db, 'one', 'mira');
  await decide(
    agent,
    api('PUT', '/repos/acorn-books/shop/pulls/7/merge', { merge_method: 'squash' }),
  );
  expect(asked.at(-1)).toMatchObject({
    ctx: AGENT,
    account_id: 'one',
    actions: ['merge_pull_request'],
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
    actions: ['push_with_git'],
    input: {
      repository: 'acorn-books/shop',
      changes: [{ ref: 'refs/heads/fix', before: null, after: commit }],
    },
    after_allow: 'agent_repeats_it',
  });
  next = { state: 'blocked', reason: 'Merge is off.' };
  expect(await decide(agent, push)).toMatchObject({
    state: 'refused',
    status: 403,
    message: 'Regular Staff: Merge is off.',
  });
  // Its own checkout reads without an ask, and it can change nothing.
  const count = asked.length;
  expect(await login(itself, clone('acorn-books/shop'))).toBe(
    Buffer.from('x-access-token:one').toString('base64'),
  );
  expect(await login(itself, push)).toContain('only an agent');
  expect(asked).toHaveLength(count);
});

test('a Ticket waits for the GitHub sign-in or a machine update, and goes on after it', async () => {
  const { db, decide, sign_ins, login } = start();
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
  const read = await decide(itself, clone('acorn-books/shop'));
  // Public code opens. GitHub hides private code, and only then does the Ticket wait.
  expect(read).toMatchObject({ state: 'run', authorization: null });
  expect(blocker()).toBeNull();
  expect(read.state === 'run' && (await read.explain!(401))).toContain('GitHub is not connected.');
  expect(blocker()).toContain('Waiting for a sign-in to GitHub');
  expect(await login(agent, api('POST', '/repos/acorn-books/shop/issues', {}))).toContain(
    'request in the chat',
  );
  expect(sign_ins).toEqual([['github', 'To work with acorn-books/shop', 'one']]);
  db.write((tx) => tx.run("UPDATE connection_accounts SET state='active'"));
  expect(blocker()).toBeNull();
  // GitHub ended the login later: the same Ticket waits again.
  const ended = await decide(itself, clone('acorn-books/shop'));
  expect(ended.state === 'run' && (await ended.explain!(401))).toContain(
    'GitHub is not connected.',
  );
  expect(blocker()).toContain('Waiting for a sign-in to GitHub');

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
  const second = await decide(itself, clone('sam-lab/engine'));
  expect(second).toMatchObject({ authorization: `Basic ${basic('two')}` });
  // The login of Sam ends at GitHub. The account of Mira must not take its place.
  expect(second.state === 'run' && (await second.explain!(401))).toContain('sam-lab/engine');
  expect(await login(itself, clone('sam-lab/engine'))).toBeNull();
  expect(blocker()).toBe('Waiting for a sign-in to GitHub, to get sam-lab/engine');
  expect(await login(itself, clone('acorn-books/shop'))).toBe(basic('one'));
  db.write((tx) => tx.run("UPDATE connection_accounts SET state='active'"));
  expect(blocker()).toBeNull();
}

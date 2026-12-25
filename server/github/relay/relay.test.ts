import { spawn } from 'node:child_process';
import http from 'node:http';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { mutations } from '../../core/graphql.ts';
import { graphql_facts, judge } from '../logic/request.ts';
import { tools_of } from '../logic/tools.ts';
import { git_environment, git_settings } from './agent_settings.ts';
import {
  from_header,
  GITHUB_ANSWER_HEADER,
  GITHUB_REQUEST_HEADER,
  read_request,
  to_header,
} from './contracts.ts';
import type { RelayAnswer, RelayRequest } from './contracts.ts';
import { HomeGitHubRelay } from './home.ts';
import type { RelayHandler } from './home.ts';
import { MachineGitHubRelay } from './machine.ts';

const HOME_LOGIN = 'Bearer the-login-of-the-home';
let folder: string;
let environment: Record<string, string>;
let allow_changes: boolean;
/** Where the way breaks after the push arrived at GitHub. */
let cut: 'before the answer' | 'in the answer' | null;
let seen: Array<string | undefined>;
const closing: Array<() => unknown> = [];

function listen(handler: http.RequestListener): Promise<number> {
  const server = http.createServer(handler);
  closing.push(() => (server.closeAllConnections(), server.close()));
  return new Promise((resolve) =>
    server.listen(0, '127.0.0.1', () => resolve((server.address() as AddressInfo).port)),
  );
}
function git(...args: string[]): Promise<{ code: number | null; text: string }> {
  return new Promise((resolve) => {
    const child = spawn('git', args, { cwd: folder, env: environment });
    let text = '';
    for (const stream of [child.stdout, child.stderr])
      stream.on('data', (data) => (text += String(data)));
    child.on('close', (code) => resolve({ code, text }));
  });
}
/** Git's own server program, behind an address that takes only the login of the home. */
function pretend_github(request: http.IncomingMessage, response: http.ServerResponse): void {
  seen.push(request.headers.authorization);
  if (request.headers.authorization !== HOME_LOGIN) return void response.writeHead(401).end();
  const [path, query = ''] = request.url!.split('?');
  const child = spawn('git', ['http-backend'], {
    env: {
      PATH: process.env.PATH,
      GIT_PROJECT_ROOT: join(folder, 'hub'),
      GIT_HTTP_EXPORT_ALL: '1',
      REMOTE_USER: 'x',
      PATH_INFO: path,
      QUERY_STRING: query,
      REQUEST_METHOD: request.method,
      CONTENT_TYPE: request.headers['content-type'] ?? '',
      GIT_PROTOCOL: String(request.headers['git-protocol'] ?? ''),
      HTTP_CONTENT_ENCODING: request.headers['content-encoding'] ?? '',
    },
  });
  request.pipe(child.stdin);
  const chunks: Buffer[] = [];
  child.stdout.on('data', (chunk: Buffer) => chunks.push(chunk));
  child.on('close', () => {
    const answer = Buffer.concat(chunks);
    const end = answer.indexOf('\r\n\r\n');
    for (const line of answer.toString('latin1', 0, end).split('\r\n')) {
      const [name, value] = line.split(': ') as [string, string];
      if (name === 'Status') response.statusCode = Number.parseInt(value);
      else response.setHeader(name, value);
    }
    if (cut === null || request.method !== 'POST')
      return void response.end(answer.subarray(end + 4));
    if (cut === 'in the answer') response.write(answer.subarray(end + 4, end + 20));
    setTimeout(() => response.destroy(), 50);
  });
}

beforeEach(async () => {
  folder = await mkdtemp(join(tmpdir(), 'relay-'));
  allow_changes = true;
  cut = null;
  seen = [];
  const port = await listen(pretend_github);
  const home = new HomeGitHubRelay({
    outgoing: async () => ({ hostname: '127.0.0.1', port }),
  });
  const handle: RelayHandler = async (judged, _body, send) => {
    if (!allow_changes && judged.kind !== 'read')
      return { status: 403, message: 'The User must allow this.' };
    await (await send(HOME_LOGIN)).pass_on();
    return null;
  };
  const home_port = await listen((request, response) => {
    const asked = from_header(String(request.headers[GITHUB_REQUEST_HEADER])) as RelayRequest;
    void home.serve(asked, request, response, handle).catch(() => response.destroy());
  });
  const machine = new MachineGitHubRelay({
    identify: (id, secret) =>
      id === 'child' && secret === 'secret' ? { child: null, command_run: null } : null,
    send: (request, body, reply) =>
      new Promise((resolve, reject) => {
        const sent = http.request({
          port: home_port,
          method: 'POST',
          headers: { [GITHUB_REQUEST_HEADER]: to_header(request) },
        });
        sent.on('error', reject);
        sent.on('response', (answer) => {
          const value = from_header(String(answer.headers[GITHUB_ANSWER_HEADER]));
          reply(value as RelayAnswer, answer).then(resolve, reject);
        });
        if (body) body.pipe(sent);
        else sent.end();
      }),
  });
  closing.push(
    () => machine.close(),
    () => home.close(),
  );
  const at = await machine.start(join(folder, 'gh.sock'));
  const certificate_file = join(folder, 'relay.pem');
  await writeFile(certificate_file, at.certificate);
  await mkdir(join(folder, 'home'));
  // A login of the person. Each use of it leaves a mark.
  await writeFile(
    join(folder, 'home/.gitconfig'),
    `[user]\nname=a\nemail=a@example.invalid\n[init]\ndefaultBranch=main\n[credential]\nhelper="!f() { echo $1 >> ${folder}/personal; echo username=x; echo password=personal; }; f"\n`,
  );
  environment = {
    PATH: process.env.PATH!,
    HOME: join(folder, 'home'),
    GIT_CONFIG_NOSYSTEM: '1',
    ...git_environment(git_settings({ ...at, certificate_file }, 'child.secret')),
  };
  await git('init', '-q', '--bare', 'hub/a/b.git');
  await git('-C', 'hub/a/b.git', 'config', 'http.receivepack', 'true');
  await git('clone', '-q', 'https://github.com/a/b.git', 'work');
  // A checkout from before the update still has the SSH address.
  await git('-C', 'work', 'remote', 'set-url', 'origin', 'git@github.com:a/b.git');
  await git('-C', 'work', 'commit', '-q', '--allow-empty', '-m', 'one');
});
afterEach(async () => {
  for (const close of closing.splice(0).reverse()) await close();
  await rm(folder, { recursive: true, force: true });
});

it('passes Git with the login of the home, stops what may not run, and gives a stranger nothing', async () => {
  expect(await git('-C', 'work', 'push', 'origin', 'main')).toMatchObject({ code: 0 });
  for (const over_ssh of [
    'git@github.com:a/b.git',
    'github.com:a/b.git',
    'ssh://git@github.com/a/b.git',
    'ssh://git@github.com:22/a/b.git',
    'ssh://git@ssh.github.com:443/a/b.git',
  ])
    expect((await git('ls-remote', over_ssh)).text).toContain('refs/heads/main');
  expect(new Set(seen)).toEqual(new Set([HOME_LOGIN]));
  await expect(readFile(join(folder, 'personal'))).rejects.toThrow('ENOENT');

  // The home stops in the middle. GitHub has the push, and the agent must not think that it failed.
  for (const place of ['before the answer', 'in the answer'] as const) {
    cut = place;
    await git('-C', 'work', 'commit', '-q', '--allow-empty', '-m', place);
    const push = await git('-C', 'work', 'push', 'origin', 'main:' + place.replaceAll(' ', '-'));
    expect(push.code).not.toBe(0);
    expect(push.text).toContain('remote: No answer came back. It can have happened.');
  }
  cut = null;
  expect((await git('-C', 'hub/a/b.git', 'branch')).text).toContain('in-the-answer');

  allow_changes = false;
  await git('-C', 'work', 'commit', '-q', '--allow-empty', '-m', 'two');
  for (const args of [['main'], ['--delete', 'main'], ['HEAD:refs/tags/v1']]) {
    const push = await git('-C', 'work', 'push', 'origin', ...args);
    expect(push.code).not.toBe(0);
    expect(push.text).toContain('remote: The User must allow this.');
  }
  expect(await git('-C', 'work', 'fetch')).toMatchObject({ code: 0 });
  const there = await git('-C', 'hub/a/b.git', 'log', '--all', '--topo-order', '--format=%s');
  expect(there.text.trim()).toBe('in the answer\nbefore the answer\none');

  seen = [];
  for (const [key, value] of Object.entries(environment))
    environment[key] = value.replace('child.secret', 'child.guess');
  expect((await git('ls-remote', 'https://github.com/a/b.git')).code).not.toBe(0);
  expect(seen).toEqual([]);
});

it('reads what an API request changes, and calls each unclear one a change', () => {
  const api = (method: string, path: string, body?: object) =>
    judge(
      { host: 'api.github.com', method, path },
      body ? Buffer.from(JSON.stringify(body)) : null,
    );
  const graphql = (query: string) => api('POST', '/graphql', { query });
  expect(graphql('query A($q:String="mutation {"){viewer{login}}').kind).toBe('read');
  expect(
    graphql(
      '# hi\nmutation A($i:X!){ a: createIssue(input:$i){issue{id}} deleteRef(input:{refId:"}"}){x} }',
    ),
  ).toMatchObject({
    kind: 'api',
    actions: ['createIssue', 'deleteRef'],
  });
  expect(mutations('mutation { ...Hidden }')).toBeNull();
  expect(
    graphql('mutation { ...Hidden } fragment Hidden on Mutation { deleteRef { x } }').kind,
  ).toBe('api');
  // A quotation mark in a comment must not hide the change after it.
  expect(
    graphql('mutation { # """\n deleteRef(input:{refId:"x"}) { clientMutationId } # """\n }'),
  ).toMatchObject({ kind: 'api', actions: ['deleteRef'] });
  expect(graphql('query { viewer { login }').kind).toBe('api');
  const inline = { query: '{repository(owner:"a",name:"b"){issue(number:1){id}}}' };
  expect(graphql_facts(Buffer.from(JSON.stringify(inline))).repository).toBe('a/b');
  expect(graphql('query A{viewer{login}} mutation B{createIssue{x}}').actions).toEqual([
    'createIssue',
  ]);
  expect(api('POST', '/graphql').kind).toBe('api');
  expect(api('DELETE', '/repos/a/b')).toMatchObject({ kind: 'api', repository: 'a/b' });
  expect(api('GET', '/repos/a/b/issues?state=open').kind).toBe('read');
  expect(api('GET', '/repos/%61/b').repository).toBe('a/b');
  const by_id = api('PUT', '/repositories/12x/pulls/1/merge');
  expect(by_id).toMatchObject({ repository: null, repository_id: '12x' });
  expect(tools_of(by_id)).toEqual(['merge_pull_request']);
  const push = { host: 'github.com', method: 'POST', path: '/a/b.git/git-receive-pack' };
  expect(tools_of(judge(push, Buffer.from('0009what')))).toEqual([
    'push_with_git',
    'delete_branch_or_tag_with_git',
  ]);
  const sent = { child: null, command_run: null, account: null, host: 'api.github.com' };
  const path = '/repos/a/b?a=1&%5Fmethod=DELETE&_method=PUT';
  const headers = ['X-HTTP-Method-Override', 'DELETE', 'Accept', 'x', 'x-method', 'PUT'];
  expect(read_request(to_header({ ...sent, method: 'POST', path, headers }))).toMatchObject({
    path: '/repos/a/b?a=1',
    headers: ['Accept', 'x'],
  });
});

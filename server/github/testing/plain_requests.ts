/** Requests of `gh` and `git` through the relay, with the real permissions and an invented GitHub. */
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { Readable } from 'node:stream';
import { text } from 'node:stream/consumers';
import { expect } from 'vitest';
import type { ConnectionOperations } from '../../connections/service.ts';
import type { RequestContext } from '../../core/contracts.ts';
import type { Database } from '../../core/database/contracts.ts';
import { create_code } from '../../drivers/makers_cloud/requests/code.ts';
import { HomeGitHubAccess, send_allowed } from '../access.ts';
import { GitHubClient } from '../client.ts';
import type { RelayRequest } from '../relay/contracts.ts';
import { HomeGitHubRelay } from '../relay/home.ts';

const API = 'api.github.com';
const TOY = '/repos/me/toy';
interface Sent {
  method: string;
  path: string;
  body?: string | object;
  host?: string;
  headers?: string[];
}
const line = (ref: string, after: string): string => {
  const update = `${'0'.repeat(40)} ${after.repeat(40)} ${ref}\0report-status`;
  return (update.length + 4).toString(16).padStart(4, '0') + update + '0000';
};
const push = (path: string, body = line('refs/heads/fix', 'a')): Sent => ({
  ...{ method: 'POST', host: 'github.com', path, body },
});
const graphql = (body: string | object, extra: Partial<Sent> = {}): Sent => ({
  ...{ method: 'POST', path: '/graphql', body },
  ...extra,
});

/** Risk: the card names one action on one repository, and GitHub does another. */
export async function check_named_is_sent(given: {
  database: Database;
  operations: ConnectionOperations;
  account_id: string;
  ctx: RequestContext;
  permit(change: object): Promise<unknown>;
  read_card(
    card_id: string,
  ): Promise<{ card: { tool: string | null; tools: { tool: string }[]; input: string } }>;
}): Promise<void> {
  const { operations, account_id, ctx, permit, read_card } = given;
  const arrived: { line: string; body: string; headers: http.IncomingHttpHeaders }[] = [];
  const github = http.createServer((request, response) => {
    void text(request).then((body) => {
      const { method, url, headers } = request;
      arrived.push({ line: `${method} ${url}`, body, headers });
      response.end('{}');
    });
  });
  await new Promise<void>((resolve) => github.listen(0, '127.0.0.1', resolve));
  const { port } = github.address() as AddressInfo;
  const outgoing = async () => ({ hostname: '127.0.0.1', port });
  const relay = new HomeGitHubRelay({ outgoing });
  const client = new GitHubClient(outgoing);
  const access = new HomeGitHubAccess(given.database, { connections: operations, client, relay });
  const send = async ({ method, path, body, host = API, headers = [] }: Sent): Promise<string> => {
    arrived.length = 0;
    const bytes = Buffer.from(typeof body === 'object' ? JSON.stringify(body) : (body ?? ''));
    let heard = '';
    const request: RelayRequest = {
      ...{ child: null, command_run: null, account: account_id, host, method, path },
      headers: ['Content-Length', String(bytes.length), ...headers],
    };
    await access.serve({ ctx, ticket_id: null }, request, Readable.from([bytes]), {
      signal: new AbortController().signal,
      reply: async (_answer, answer) => void (heard = await text(answer)),
    });
    return heard;
  };
  /** The card of a request, and then what arrives for the same request without a question. */
  const named = async (sent: Sent) => {
    await permit({ permission: 'changes' });
    const card_id = /Card (\S+) waits/.exec(await send(sent))?.[1];
    expect(arrived, sent.path).toEqual([]);
    if (!card_id) throw new Error(`no card for ${sent.path}`);
    const { card } = await read_card(card_id);
    const input = JSON.parse(card.input) as Record<string, unknown>;
    await permit({ permission: 'none' });
    await send(sent);
    expect(arrived, sent.path).toHaveLength(1);
    return { tool: card.tool, tools: card.tools.map(({ tool }) => tool), input, went: arrived[0]! };
  };
  try {
    // Two readers can understand these in two ways, so nothing goes out, also with no permissions.
    await permit({ permission: 'none' });
    const refused: Sent[] = [
      ...[
        '/git/refs/../../../../me/site',
        '/git/refs/heads/%2e%2e/%2E%2e/..',
        '/git/refs/.%2e/x',
        '/git/refs/%252e%252e/x',
        '/git/refs/..%2f..%2fx',
        '/git/refs/%2e%2e%5c..',
        '/git/refs/a%252fb',
        '/git/refs\\..\\..\\..\\site',
        '/labels/..',
        '/labels/.',
        '/labels/x#/../..',
        '/labels/x#',
        '//labels/x',
        '/labels//x',
        '/labels/%2',
        '/contents/a/%2%65./b',
      ].map((path) => ({ method: 'DELETE', path: TOY + path })),
      { method: 'DELETE', path: '/repos/me%2Ftoy/labels/x' },
      { method: 'DELETE', path: '//invented.example/repos/me/toy' },
      push('/me/toy/../site.git/git-receive-pack'),
      push('/me/toy.git/%2e%2e/site.git/git-receive-pack'),
      {
        ...push('/me/toy.git/git-receive-pack'),
        headers: ['Content-Encoding', 'gzip'],
      },
      graphql({ query: '{viewer{login}}' }, { headers: ['Content-Encoding', 'gzip'] }),
      graphql(
        { query: '{viewer{login}}' },
        {
          headers: ['Content-Type', 'application/json; charset=utf-7'],
        },
      ),
    ];
    for (const sent of refused) {
      expect(await send(sent), sent.path).toContain('nothing was sent');
      expect(arrived, sent.path).toEqual([]);
    }
    // A card of an earlier release can hold such an address.
    const old = { host: API, method: 'DELETE', path: `${TOY}/labels/..`, body: null };
    expect(await send_allowed(client, 'invented', old)).toMatchObject({
      value: { ok: false, code: 'address_refused', unclear: false },
    });
    expect(arrived).toEqual([]);

    for (const [method, path, tool, goes_to] of [
      ['PUT', `${TOY}/pulls/1\\merge`, 'merge_pull_request', `${TOY}/pulls/1/merge`],
      ['DELETE', '/repos/%6de/to%79', 'delete_repository', TOY],
      ['DELETE', `${TOY}/l%61bels/feature%2Fx`, 'delete_label', `${TOY}/labels/feature%2Fx`],
      ['DELETE', `${TOY}/labels/a%2e%2Eb`, 'delete_label', `${TOY}/labels/a..b`],
      [
        'DELETE',
        `${TOY}/git/refs/heads/feature%2Fx`,
        'delete_ref',
        `${TOY}/git/refs/heads/feature%2Fx`,
      ],
      [
        'DELETE',
        `${TOY}/contents/.github/a?x=../..?y`,
        'delete_file',
        `${TOY}/contents/.github/a?x=../..?y`,
      ],
      ['POST', `${TOY}/merges?/../../site`, 'merge_branch', `${TOY}/merges?/../../site`],
    ] as const) {
      const { tool: card_tool, input, went } = await named({ method, path });
      expect([card_tool, input.path]).toEqual([tool, goes_to]);
      expect(went.line).toBe(`${method} ${goes_to}`);
    }
    const branch = await named(push('/me/toy.git/git-receive-pack'));
    expect(branch.input).toMatchObject({
      repository: 'me/toy',
      changes: [{ ref: 'refs/heads/fix' }],
    });
    expect(branch.went.line).toBe('POST /me/toy.git/git-receive-pack');

    // What was judged goes out, and not a second value of the same name.
    const twice =
      '{"query":"mutation{deleteRef(input:{}){x}}","query":"mutation{addStar(input:{}){x}}","other":1}';
    const one = await named(graphql(twice));
    expect(one.tool).toBe('star_repository');
    expect(JSON.parse(one.went.body)).toEqual({ query: 'mutation{addStar(input:{}){x}}' });
    expect(one.went.body).not.toContain('deleteRef');
    expect(one.went.headers['content-length']).toBe(String(one.went.body.length));
    const content = 'see ../../x and /a/%2e%2e';
    const file = await named({
      ...{ method: 'PUT', path: `${TOY}/contents/a.md` },
      body: `{"message":"x","message":"${content}","content":"${content}"}`,
    });
    expect(file.input.body).toEqual({ message: content, content });
    expect(JSON.parse(file.went.body)).toEqual(file.input.body);
    // The late "Allow" sends the same.
    arrived.length = 0;
    await send_allowed(client, 'invented', file.input);
    expect(arrived[0]).toMatchObject({ line: file.went.line, body: file.went.body });

    // One operation of several, and a change inside a fragment, have no line, so no Allow fits.
    const two = 'query A{viewer{login}} mutation B{mergeBranch(input:{}){x}}';
    expect((await named(graphql({ query: two, operationName: 'A' }))).tool).toBe('merge_branch');
    const custom = (choices: object) => permit({ permission: 'custom', choices });
    await custom({ other_changes_with_gh: 'allow', push_with_git: 'allow', merge_branch: 'off' });
    const hidden = 'mutation{...F} fragment F on Mutation{mergeBranch(input:{}){x}}';
    for (const unclear of [
      graphql({ query: hidden }),
      graphql({ query: 'mutation{' }),
      graphql([{ query: hidden }]),
      graphql({ query: hidden }, { path: '/GraphQL' }),
      graphql({ query: '{viewer{login}}' }, { path: '/graphql?query=x' }),
      { method: 'POST', path: `${TOY}/dispatches`, body: '_method=DELETE' },
      { method: 'POST', path: '/me/toy/settings', host: 'github.com' },
      push('/me/toy.git/git-receive-pack', '0009what'),
    ]) {
      const card_id = /Card (\S+) waits/.exec(await send(unclear))?.[1];
      expect(arrived, unclear.path).toEqual([]);
      expect((await read_card(card_id!)).card.tool).toBeNull();
    }
    for (const merges of [
      graphql({ query: two }),
      graphql({ query: 'mutation{createDeployment(input:{}){x}}' }),
      { method: 'POST', path: `${TOY}/deployments`, body: { ref: 'main' } },
    ]) {
      expect(await send(merges)).toContain('merge_branch is Off');
      expect(arrived).toEqual([]);
    }
    await send({ method: 'POST', path: `${TOY}/dispatches`, body: { event_type: 'x' } });
    expect(arrived).toHaveLength(1);
    await custom({ other_changes_with_gh: 'off' });
    expect(await send(graphql({ query: hidden }))).toContain('is Off');
    await permit({ permission: 'none' });
    await send(graphql({ query: hidden }));
    expect(arrived).toHaveLength(1);

    // The merge of a cloud Worker is a `gh pr merge`, so "Merge a pull request" decides it, also
    // into the default branch.
    const head = 'a'.repeat(40);
    let merged = false;
    let heard = '';
    const cloud = create_code({
      checkout: tmpdir(),
      async run(program, args) {
        const say = (stdout: string, code = 0) => ({ code, stdout, stderr: '' });
        if (program === 'git') return say('https://github.com/me/toy.git');
        if (args[1] === 'view') return say(`${merged ? 'MERGED' : 'OPEN'} main ${head}`);
        const input = { pullRequestId: 'PR_1', expectedHeadOid: args.at(-1), mergeMethod: 'MERGE' };
        const query = 'mutation($input:X!){mergePullRequest(input:$input){clientMutationId}}';
        heard = await send(graphql({ query, variables: { input } }));
        merged = arrived.some(({ body }) => body.includes('mergePullRequest'));
        return say(heard, merged ? 0 : 1);
      },
    });
    const merge = () => cloud.merge_pull_request('7', head, async () => {});
    await custom({ merge_pull_request: 'off' });
    expect(await merge()).toMatch(/^Nothing was merged.*merge_pull_request is Off/s);
    expect(merged).toBe(false);
    await custom({ merge_pull_request: 'ask' });
    expect(await merge()).toMatch(/^Nothing was merged.*The User must allow this/s);
    expect(merged).toBe(false);
    // The late "Allow" still merges only that commit.
    const asked = await read_card(/Card (\S+) waits/.exec(heard)![1]!);
    arrived.length = 0;
    await send_allowed(client, 'invented', JSON.parse(asked.card.input) as Record<string, unknown>);
    expect(arrived[0]!.body).toContain(head);
    await custom({ merge_pull_request: 'allow' });
    expect(await merge()).toEqual({ did: `It is merged into main, with the commit ${head}.` });
    await permit({ permission: 'none' });
  } finally {
    relay.close();
    github.closeAllConnections();
    github.close();
  }
}

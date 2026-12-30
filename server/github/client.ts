/** The home's own requests to GitHub, with the login of one account. */
import http from 'node:http';
import type { IncomingHttpHeaders } from 'node:http';
import type { CommitAuthor } from './relay/contracts.ts';
import type { HomeRelayOptions } from './relay/home.ts';
import type { GitHubRepository } from './contracts.ts';
import { is_record } from '../core/records.ts';

const ANSWER_SECONDS = 30;
const PAGE = 100;
const LARGEST_ANSWER_BYTES = 32 * 1024 * 1024;

export interface GitHubAnswer {
  readonly status: number;
  readonly text: string;
  readonly headers: IncomingHttpHeaders;
}
export interface GitHubCall {
  readonly host?: string;
  readonly method?: string;
  readonly path: string;
  readonly body?: string;
  readonly signal?: AbortSignal;
}
/** Git sends a name with its key, and the API takes the key alone. */
export function authorization(host: string, token: string): string {
  return host === 'github.com' || host === 'gist.github.com'
    ? 'Basic ' + Buffer.from('x-access-token:' + token).toString('base64')
    : 'token ' + token;
}

/** When GitHub answers again, in Unix seconds. Null: the limit did not cause this answer. */
export function limited_until({ status, text, headers }: GitHubAnswer): number | null {
  const over =
    status === 429 ||
    (status === 403 &&
      (headers['x-ratelimit-remaining'] === '0' || headers['retry-after'] !== undefined)) ||
    // GraphQL says 200 also then.
    (status === 200 && /"type"\s*:\s*"RATE_LIMITED"/.test(text));
  if (!over) return null;
  const now = Math.floor(Date.now() / 1000);
  const after = Number(headers['retry-after'] ?? NaN);
  const reset = Number(headers['x-ratelimit-reset'] ?? NaN);
  return Number.isFinite(after) ? now + after : Number.isFinite(reset) ? reset : now + 60;
}

export class GitHubClient {
  private readonly outgoing: HomeRelayOptions['outgoing'];
  constructor(outgoing: HomeRelayOptions['outgoing']) {
    this.outgoing = outgoing;
  }
  async call(token: string | null, call: GitHubCall): Promise<GitHubAnswer> {
    const { status, bytes, headers } = await this.request(token, call);
    return { status, text: bytes.toString('utf8'), headers };
  }
  async download_archive(location: string) {
    const url = new URL(location);
    if (url.origin !== 'https://codeload.github.com' || url.username || url.password)
      throw new Error('Invalid GitHub archive address.');
    // A private archive URL already carries its own temporary permission.
    const address = await this.outgoing();
    return new Promise<{ status: number; stream: import('node:stream').Readable | null }>(
      (resolve, reject) => {
        const request = http.get(
          {
            ...address,
            path: url.pathname + url.search,
            headers: { host: url.hostname, 'user-agent': 'regular-staff' },
          },
          (response) => {
            const status = response.statusCode!;
            if (status !== 200) response.resume();
            resolve({ status, stream: status === 200 ? response : null });
          },
        );
        request.setTimeout(ANSWER_SECONDS * 1000, () =>
          request.destroy(new Error('GitHub stopped responding.')),
        );
        request.once('error', reject);
      },
    );
  }
  private async request(
    token: string | null,
    call: GitHubCall,
  ): Promise<{ status: number; bytes: Buffer; headers: IncomingHttpHeaders }> {
    const host = call.host ?? 'api.github.com';
    const address = await this.outgoing();
    return await new Promise((resolve, reject) => {
      const request = http.request({
        ...address,
        method: call.method ?? 'GET',
        path: call.path,
        signal: AbortSignal.any([
          AbortSignal.timeout(ANSWER_SECONDS * 1000),
          ...(call.signal ? [call.signal] : []),
        ]),
        headers: {
          host,
          accept: 'application/vnd.github+json',
          'user-agent': 'regular-staff',
          ...(token ? { authorization: authorization(host, token) } : {}),
          ...(call.body === undefined
            ? {}
            : {
                'content-type': 'application/json',
                'content-length': Buffer.byteLength(call.body),
              }),
        },
      });
      request.once('error', reject);
      request.once('response', (answer) => {
        const chunks: Buffer[] = [];
        let size = 0;
        answer.on('data', (chunk: Buffer) => {
          size += chunk.length;
          if (size > LARGEST_ANSWER_BYTES) request.destroy(new Error('The answer is too large.'));
          chunks.push(chunk);
        });
        answer.once('error', reject);
        answer.once('end', () =>
          resolve({
            status: answer.statusCode!,
            bytes: Buffer.concat(chunks),
            headers: answer.headers,
          }),
        );
      });
      request.end(call.body);
    });
  }
  async json(token: string | null, call: GitHubCall): Promise<unknown> {
    const answer = await this.call(token, call);
    if (answer.status >= 400) throw new Error(`GitHub answered ${answer.status}.`);
    return JSON.parse(answer.text) as unknown;
  }
  /** False only when GitHub says that the login ended. */
  async login_works(token: string): Promise<boolean> {
    return (await this.call(token, { path: '/user' })).status !== 401;
  }
  /** With the address that GitHub gives to each account, and never a real one. */
  async commit_author(token: string): Promise<CommitAuthor> {
    const { id, login } = (await this.json(token, { path: '/user' })) as {
      id: number;
      login: string;
    };
    return { name: login, email: `${id}+${login}@users.noreply.github.com` };
  }
  /** What this account can do there, or null when it cannot open the repository. */
  async access(token: string, repository: string): Promise<{ readonly push: boolean } | null> {
    const answer = await this.call(token, { path: `/repos/${repository}` });
    if (answer.status !== 200) return null;
    const found: unknown = JSON.parse(answer.text);
    const permissions = is_record(found) && is_record(found.permissions) ? found.permissions : {};
    return { push: permissions.push === true };
  }
  /** The name of the repository with this ID, if this account can see it. */
  async repository_of_id(token: string, id: string): Promise<string | null> {
    const answer = await this.call(token, { path: `/repositories/${id}` });
    if (answer.status !== 200) return null;
    const { full_name } = JSON.parse(answer.text) as { full_name?: string };
    return full_name ?? null;
  }
  /** The repository that holds one of these GraphQL IDs, if this account can see it. */
  async repository_of_nodes(token: string, ids: readonly string[]): Promise<string | null> {
    const inner = 'repository{nameWithOwner}';
    const answer = await this.call(token, {
      method: 'POST',
      path: '/graphql',
      body: JSON.stringify({
        query: `query($ids:[ID!]!){nodes(ids:$ids){... on Repository{nameWithOwner} ${[
          'PullRequest',
          'Issue',
          'Ref',
          'IssueComment',
          'PullRequestReview',
          'PullRequestReviewThread',
          'Label',
          'Milestone',
        ]
          .map((type) => `... on ${type}{${inner}}`)
          .join(' ')}}}`,
        variables: { ids },
      }),
    });
    if (answer.status !== 200) return null;
    const { data } = JSON.parse(answer.text) as {
      data?: {
        nodes?: ({ nameWithOwner?: string; repository?: { nameWithOwner: string } } | null)[];
      };
    };
    for (const node of data?.nodes ?? []) {
      const name = node?.nameWithOwner ?? node?.repository?.nameWithOwner;
      if (name) return name;
    }
    return null;
  }
  /** The branches whose name starts with one of these, with their commits. */
  async branch_heads(
    token: string,
    repository: string,
    starts: readonly string[],
  ): Promise<Map<string, string>> {
    const found = new Map<string, string>();
    for (const start of new Set(starts)) {
      const refs = (await this.json(token, {
        path: `/repos/${repository}/git/matching-refs/heads/${start.split('/').map(encodeURIComponent).join('/')}?per_page=${PAGE}`,
      })) as Array<{ ref: string; object: { sha: string } }>;
      for (const { ref, object } of refs) found.set(ref.slice('refs/heads/'.length), object.sha);
    }
    return found;
  }
  /** The repositories that the account can push to, the latest change first. */
  async repositories(token: string): Promise<GitHubRepository[]> {
    const found = new Map<string, GitHubRepository>();
    for (let page = 1; ; page++) {
      const items = (await this.json(token, {
        path: `/user/repos?per_page=${PAGE}&sort=pushed&page=${page}`,
      })) as Array<GitHubRepository & { archived: boolean; permissions?: { push: boolean } }>;
      for (const { full_name, default_branch, archived, permissions } of items)
        if (!archived && permissions?.push) found.set(full_name, { full_name, default_branch });
      if (items.length < PAGE) return [...found.values()];
    }
  }
  /** Ends a login of the short code at GitHub. False: GitHub did not confirm it. */
  async end_login(token: string): Promise<boolean> {
    const answer = await this.call(null, {
      method: 'POST',
      path: '/credentials/revoke',
      body: JSON.stringify({ credentials: [token] }),
    }).catch(() => null);
    return answer?.status === 202;
  }
}

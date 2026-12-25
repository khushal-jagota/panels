import type { ToolEffect } from '../../shared/connections.ts';

/** GitHub hosts that take the login. A request to another host goes out without one. */
export const LOGIN_HOSTS: ReadonlySet<string> = new Set([
  'github.com',
  'gist.github.com',
  'api.github.com',
  'uploads.github.com',
]);
const GIT_HOSTS: ReadonlySet<string> = new Set(['github.com', 'gist.github.com']);

export interface RefUpdate {
  readonly ref: string;
  readonly before: string;
  readonly after: string;
}
export interface GitHubRequest {
  readonly host: string;
  readonly method: string;
  /** Path and query. */
  readonly path: string;
}
/** Which part of a body the check needs before the request can go on. */
export type NeededBody = 'none' | 'json' | 'push';
export interface JudgedRequest {
  readonly kind: 'read' | 'push' | 'delete_ref' | 'api';
  readonly effect: ToolEffect;
  /** `owner/name`, when the request names one. */
  readonly repository: string | null;
  /** What GitHub calls the actions: `createIssue`, or `POST /repos/{owner}/{repo}/issues`. */
  readonly actions: readonly string[];
  readonly updates: readonly RefUpdate[];
}

export function needed_body({ host, method, path }: GitHubRequest): NeededBody {
  const [name] = path.split('?');
  if (method === 'GET' || method === 'HEAD') return 'none';
  if (GIT_HOSTS.has(host)) {
    if (name!.endsWith('/git-receive-pack')) return 'push';
    return 'none';
  }
  return host === 'api.github.com' ? 'json' : 'none';
}

export function repository_of({ host, path }: GitHubRequest): string | null {
  const name = path.split('?')[0]!;
  const match =
    host === 'github.com'
      ? /^\/([\w.-]+)\/([\w.-]+?)(?:\.git)?(?:\/|$)/.exec(name)
      : /^\/repos\/([\w.-]+)\/([\w.-]+)(?:\/|$)/.exec(name);
  return match && `${match[1]}/${match[2]}`;
}

/** `body` is the part that `needed_body` names. Null means that it was too large to read. */
export function judge(request: GitHubRequest, body: Buffer | null): JudgedRequest {
  const { host, method, path } = request;
  const name = path.split('?')[0]!;
  const read = (repository = repository_of(request)): JudgedRequest => ({
    kind: 'read',
    effect: 'read',
    repository,
    actions: [],
    updates: [],
  });
  if (method === 'GET' || method === 'HEAD') return read();
  if (GIT_HOSTS.has(host)) {
    if (name.endsWith('/git-upload-pack')) return read();
    if (name.endsWith('/git-receive-pack')) {
      const updates = body && ref_updates(body);
      // Git first sends an empty push to learn if the login works.
      if (updates?.length === 0) return read();
      const deletes = updates?.some(({ after }) => /^0+$/.test(after)) ?? false;
      return {
        kind: deletes ? 'delete_ref' : 'push',
        effect: deletes ? 'delete' : 'change',
        repository: repository_of(request),
        actions: [],
        updates: updates ?? [],
      };
    }
    // Files of Git LFS go up before the push, and nothing uses them until the push that asks.
    if (/\/info\/lfs\/(?:objects\/batch|locks\/verify)$/.test(name)) return read();
  }
  if (host === 'api.github.com' && name === '/graphql') {
    const actions = mutations(json(body)?.query);
    if (actions?.length === 0) return read(null);
    return {
      kind: 'api',
      effect: actions?.some((action) => /^(?:delete|remove)/i.test(action)) ? 'delete' : 'change',
      repository: null,
      actions: actions ?? [],
      updates: [],
    };
  }
  if (host === 'api.github.com' && /^\/markdown(?:\/raw)?$/.test(name)) return read();
  return {
    kind: 'api',
    effect: method === 'DELETE' ? 'delete' : 'change',
    repository: repository_of(request),
    actions: [`${method} ${name}`],
    updates: [],
  };
}

/** GitHub's IDs in GraphQL: a short type, a line and a code. */
const NODE_ID = /^[A-Z][A-Za-z]{0,11}_[A-Za-z0-9_-]{6,}$/;
/** The repository that the variables of a GraphQL request name, and the IDs of things in one. */
export function graphql_facts(body: Buffer | null): {
  readonly repository: string | null;
  readonly ids: readonly string[];
} {
  const { variables } = (json(body) ?? {}) as { variables?: unknown };
  const ids = new Set<string>();
  let repository: string | null = null;
  const visit = (value: unknown): void => {
    if (typeof value === 'string') {
      if (NODE_ID.test(value)) ids.add(value);
    } else if (value !== null && typeof value === 'object') {
      const { owner, name, repo } = value as Record<string, unknown>;
      const named = repo ?? name;
      if (typeof owner === 'string' && typeof named === 'string')
        repository ??= `${owner}/${named}`;
      Object.values(value).forEach(visit);
    }
  };
  visit(variables);
  // GitHub takes at most 100 at a time, and any one of them names the repository.
  return { repository, ids: [...ids].slice(0, 100) };
}

function json(body: Buffer | null): { query?: unknown } | null {
  try {
    const value: unknown = body && JSON.parse(body.toString('utf8'));
    return typeof value === 'object' ? value : null;
  } catch {
    return null;
  }
}

/** The changes that a GraphQL text asks for. Null means that the text is not clear. */
export function mutations(query: unknown): string[] | null {
  if (typeof query !== 'string') return null;
  const text = query.replace(/"""[\s\S]*?"""|"(?:\\.|[^"\\\n])*"/g, '""').replace(/#[^\n]*/g, '');
  const found: string[] = [];
  let depth = 0;
  let parentheses = 0;
  let operation = '';
  for (const [token] of text.matchAll(/[{}()]|\.\.\.|[A-Za-z_]\w*\s*:?/g)) {
    if (token === '(') parentheses += 1;
    else if (token === ')') parentheses -= 1;
    else if (parentheses > 0) continue;
    else if (token === '{') depth += 1;
    else if (token === '}') {
      depth -= 1;
      if (depth === 0) operation = '';
    } else if (depth === 0) operation ||= token.trim();
    else if (operation === 'mutation' && depth === 1) {
      // A fragment can hold changes that this does not follow.
      if (token === '...') return null;
      if (!token.endsWith(':')) found.push(token.trim());
    }
  }
  return depth === 0 && parentheses === 0 ? found : null;
}

/** Where the list of branches in a push ends, or null when more bytes must come first. */
export function push_header_length(bytes: Buffer): number | null {
  let at = 0;
  while (at + 4 <= bytes.length) {
    const size = Number.parseInt(bytes.toString('latin1', at, at + 4), 16);
    if (!Number.isInteger(size)) return bytes.length;
    if (size === 0) return at + 4;
    at += Math.max(size, 4);
  }
  return null;
}
/** Null means that the bytes are not a push that this can read. */
export function ref_updates(bytes: Buffer): RefUpdate[] | null {
  const updates: RefUpdate[] = [];
  let at = 0;
  while (at + 4 <= bytes.length) {
    const size = Number.parseInt(bytes.toString('latin1', at, at + 4), 16);
    if (size === 0) return updates;
    if (!Number.isInteger(size) || size < 4 || at + size > bytes.length) return null;
    const line = bytes.toString('utf8', at + 4, at + size).split('\0')[0]!;
    at += size;
    if (line.startsWith('shallow ')) continue;
    const match = /^([0-9a-f]{40,64}) ([0-9a-f]{40,64}) (.+?)\n?$/.exec(line);
    if (!match) return null;
    updates.push({ before: match[1]!, after: match[2]!, ref: match[3]! });
  }
  return null;
}

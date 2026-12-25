import { Kind, parse, valueFromASTUntyped, visit as visit_graphql } from 'graphql';
import type { ArgumentNode, DocumentNode } from 'graphql';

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
  /** Path and query, as `plain_path` gives them. */
  readonly path: string;
}
/** Which part of a body the check needs before the request can go on. */
export type NeededBody = 'none' | 'json' | 'push';
export interface JudgedRequest {
  readonly kind: 'read' | 'push' | 'delete_ref' | 'api';
  /** `owner/name`, when the request names one. */
  readonly repository: string | null;
  /** `/repositories/ID/...` is a second address of `/repos/OWNER/NAME/...`. This is the ID as it came. */
  readonly repository_id: string | null;
  /** What GitHub calls the actions: `createIssue`, or `POST /repos/{owner}/{repo}/issues`. */
  readonly actions: readonly string[];
  readonly updates: readonly RefUpdate[];
  /** Nobody can say what this does, so no choice for a line of the list fits it. */
  readonly unclear: boolean;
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

/** The text itself when it is not a valid encoding. */
export function decoded(text: string): string {
  try {
    return decodeURIComponent(text);
  } catch {
    return text;
  }
}
/** GitHub reads `12x` as 12, so only GitHub can say which repository this is. */
function repository_id_of({ host, path }: GitHubRequest): string | null {
  if (GIT_HOSTS.has(host)) return null;
  return /^\/repositories\/([^/?]+)/.exec(path)?.[1] ?? null;
}

/** `body` is the part that `needed_body` names. Null means that it was too large to read. */
export function judge(request: GitHubRequest, body: Buffer | null): JudgedRequest {
  const { host, method, path } = request;
  const name = path.split('?')[0]!;
  const repository_id = repository_id_of(request);
  const read = (repository = repository_of(request)): JudgedRequest => ({
    kind: 'read',
    repository,
    repository_id,
    actions: [],
    updates: [],
    unclear: false,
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
        repository: repository_of(request),
        repository_id,
        actions: [],
        updates: updates ?? [],
        unclear: updates === null,
      };
    }
    // Files of Git LFS go up before the push, and nothing uses them until the push that asks.
    if (/\/info\/lfs\/(?:objects\/batch|locks\/verify)$/.test(name)) return read();
  }
  // GitHub also takes this name with capitals.
  if (host === 'api.github.com' && /^\/graphql/i.test(name)) {
    const actions = path === '/graphql' ? mutations(json(body)?.query) : null;
    if (actions?.length === 0) return read(null);
    return {
      kind: 'api',
      repository: null,
      repository_id,
      actions: actions ?? [],
      updates: [],
      unclear: actions === null,
    };
  }
  if (host === 'api.github.com' && /^\/markdown(?:\/raw)?$/.test(name)) return read();
  return {
    kind: 'api',
    repository: repository_of(request),
    repository_id,
    actions: [`${method} ${name}`],
    updates: [],
    // The pages of GitHub have addresses that nobody described, and a text that is not JSON can hold
    // fields that this cannot see.
    unclear:
      (GIT_HOSTS.has(host) && !name.includes('/info/lfs/')) ||
      (body !== null && body.length > 0 && json(body) === null),
  };
}

/**
 * The text that goes to GitHub in place of `body`, or null when the text goes as it came. A field
 * that is there two times has one value after this, and GitHub gets the one that was judged.
 */
export function judged_text(
  request: GitHubRequest,
  judged: JudgedRequest,
  body: Buffer,
): Buffer | null {
  if (needed_body(request) !== 'json' || judged.unclear || body.length === 0) return null;
  const value = json(body);
  // `/markdown/raw` takes plain text.
  if (value === null) return null;
  const { query, variables, operationName } = value;
  return Buffer.from(
    JSON.stringify(request.path === '/graphql' ? { query, variables, operationName } : value),
  );
}

/** GitHub's IDs in GraphQL: a short type, a line and a code. */
const NODE_ID = /^[A-Z][A-Za-z]{0,11}_[A-Za-z0-9_-]{6,}$/;
/** The repository that a GraphQL request names, and the IDs of things in one. */
export function graphql_facts(body: Buffer | null): {
  readonly repository: string | null;
  readonly ids: readonly string[];
} {
  const { query, variables } = (json(body) ?? {}) as { query?: unknown; variables?: unknown };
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
  const document = graphql_document(query);
  // Agents also write the names into the text itself.
  if (document)
    visit_graphql(document, {
      Field: (field) => visit(Object.fromEntries((field.arguments ?? []).map(literal))),
    });
  // GitHub takes at most 100 at a time, and any one of them names the repository.
  return { repository, ids: [...ids].slice(0, 100) };
}

function literal({ name, value }: ArgumentNode): [string, unknown] {
  return [name.value, valueFromASTUntyped(value)];
}
function json(
  body: Buffer | null,
): { query?: unknown; variables?: unknown; operationName?: unknown } | null {
  try {
    const value: unknown = body && JSON.parse(body.toString('utf8'));
    return typeof value === 'object' ? value : null;
  } catch {
    return null;
  }
}

function graphql_document(query: unknown): DocumentNode | null {
  if (typeof query !== 'string') return null;
  try {
    return parse(query, { noLocation: true });
  } catch {
    return null;
  }
}
/** The changes that a GraphQL text asks for. Null means that the text is not clear. */
export function mutations(query: unknown): string[] | null {
  const document = graphql_document(query);
  if (document === null) return null;
  const found: string[] = [];
  for (const definition of document.definitions) {
    if (definition.kind === Kind.FRAGMENT_DEFINITION) continue;
    if (definition.kind !== Kind.OPERATION_DEFINITION) return null;
    if (definition.operation === 'query') continue;
    for (const selection of definition.selectionSet.selections) {
      // A fragment can hold changes that this does not follow.
      if (selection.kind !== Kind.FIELD) return null;
      found.push(selection.name.value);
    }
  }
  return found;
}

function line_size(bytes: Buffer, at: number): number | null {
  const digits = bytes.toString('latin1', at, at + 4);
  return /^[0-9a-f]{4}$/i.test(digits) ? Number.parseInt(digits, 16) : null;
}
/** Where the list of branches in a push ends, or null when more bytes must come first. */
export function push_header_length(bytes: Buffer): number | null {
  let at = 0;
  while (at + 4 <= bytes.length) {
    const size = line_size(bytes, at);
    if (size === null) return bytes.length;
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
    const size = line_size(bytes, at);
    if (size === 0) return updates;
    if (size === null || size < 4 || at + size > bytes.length) return null;
    const line = bytes.toString('utf8', at + 4, at + size).split('\0')[0]!;
    at += size;
    if (line.startsWith('shallow ')) continue;
    const match = /^([0-9a-f]{40,64}) ([0-9a-f]{40,64}) (.+?)\n?$/.exec(line);
    if (!match) return null;
    updates.push({ before: match[1]!, after: match[2]!, ref: match[3]! });
  }
  return null;
}

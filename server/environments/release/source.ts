import { readFileSync } from 'node:fs';

export const RELEASE_REPOSITORY = 'regularstaff/regular-staff';
export const PREVIOUS_RELEASE_REPOSITORY = 'khushal-jagota/panels';
// GitHub keeps a repository's numeric ID through a rename.
const RELEASE_REPOSITORY_ID = '1308911820';
const RELEASE_REPOSITORY_API = `https://api.github.com/repositories/${RELEASE_REPOSITORY_ID}`;

// GitHub puts the owning repository ID in the asset URL. This path format is not guaranteed.
export function release_asset_number(url: URL): boolean {
  if (url.username || url.password || url.origin !== 'https://release-assets.githubusercontent.com')
    return false;
  const id = /^\/github-production-release-asset\/(\d+)\//.exec(url.pathname)?.[1];
  if (!id) return false;
  if (id !== RELEASE_REPOSITORY_ID)
    throw new UntrustedRelease('The release file belongs to another repository.');
  return true;
}
export const TRUSTED_RELEASE_WORKFLOW = '.github/workflows/publish-typescript-release.yml';
const MAX_REDIRECTS = 5;

/** Homes from before the rename keep the old name in their service file, which a failed update puts back. */
export function current_release_repository(saved: string): string {
  return saved === 'khushal-jagota/headroom' || saved === PREVIOUS_RELEASE_REPOSITORY
    ? RELEASE_REPOSITORY
    : saved;
}

// The signing job reads an earlier publication. Only our GitHub run can use the numbered source.
export function signing_release_repository(environment: Readonly<NodeJS.ProcessEnv>): string {
  if (environment.GITHUB_REPOSITORY_ID !== RELEASE_REPOSITORY_ID)
    throw new Error('The signing job needs the official release repository.');
  return RELEASE_REPOSITORY;
}

export function release_api(repository: string): string {
  if (!/^[\w.-]+\/[\w.-]+$/.test(repository)) throw new Error('Invalid release repository');
  return repository === RELEASE_REPOSITORY
    ? RELEASE_REPOSITORY_API
    : `https://api.github.com/repos/${repository}`;
}

/** A release that the checks refuse. Its message is for the person. */
export class UntrustedRelease extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'UntrustedRelease';
  }
}

/** The host gave no answer, or it said to come later. */
export class ReleaseHostBusy extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = 'ReleaseHostBusy';
  }
}
/** GitHub also uses 403 for its limit of requests. */
export function says_later({ status, headers }: Response): boolean {
  if (status === 429 || status >= 500) return true;
  return (
    status === 403 && (headers.get('x-ratelimit-remaining') === '0' || headers.has('retry-after'))
  );
}

export function release_request_headers(
  token_file: string | null,
  accept = 'application/vnd.github+json',
): Record<string, string> {
  if (token_file === null) return { Accept: accept };
  const token = readFileSync(token_file, 'utf8').trim();
  if (!token) throw new Error('The repository update credential is unavailable.');
  return { Accept: accept, Authorization: `Bearer ${token}` };
}

/** Follows each redirect itself: every hop stays on HTTPS, and the token stays with GitHub's API. */
export async function fetch_release(
  fetcher: typeof fetch,
  address: string | URL,
  headers: Record<string, string>,
  signal: AbortSignal,
): Promise<Response> {
  let url = new URL(address);
  let sent = headers;
  for (let redirects = 0; redirects <= MAX_REDIRECTS; redirects++) {
    const response = await fetcher(url, {
      method: 'GET',
      headers: sent,
      redirect: 'manual',
      signal,
    });
    const location = response.headers.get('location');
    if (![301, 302, 303, 307, 308].includes(response.status) || location === null) return response;
    await response.body?.cancel();
    const next = new URL(location, url);
    if (next.protocol !== 'https:')
      throw new UntrustedRelease('The release download redirect must use HTTPS.');
    if (String(address).startsWith(RELEASE_REPOSITORY_API + '/')) {
      if (String(address).startsWith(RELEASE_REPOSITORY_API + '/releases?'))
        throw new UntrustedRelease('The numbered release list cannot redirect.');
      release_asset_number(next);
    }
    if (next.origin !== url.origin) {
      const { Authorization: _token, ...anonymous } = sent;
      sent = anonymous;
    }
    url = next;
  }
  throw new UntrustedRelease('The release request had too many redirects.');
}

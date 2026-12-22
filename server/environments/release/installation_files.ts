/**
 * The files that a first install reads without GitHub's API. One permanent GitHub release holds
 * a copy of each release's publication.json under its commit, and the newest one once more.
 */
import { is_record } from '../../core/records.ts';
import { find_trusted_publication } from './published_releases.ts';
import { fetch_release, release_api } from './source.ts';

/** Every reader of the release list skips this tag, and the pre-release mark. */
export const INSTALLATION_FILES_TAG = 'installation-files';
export const NEWEST_INSTALLATION_FILE = 'newest.json';

export interface InstallationFilesOptions {
  readonly repository: string;
  readonly release_tag: string;
  readonly token: string;
  readonly signal: AbortSignal;
  readonly fetch?: typeof fetch;
}
interface Asset {
  readonly id: number;
  readonly name: string;
}

/** The place in the order of builds. A second run of an older build stays older. */
function build_order(publication: unknown): [number, number] {
  const source = is_record(publication) ? publication.source_run : null;
  const run = is_record(source) ? Number(source.run_id) : NaN;
  const attempt = is_record(source) ? Number(source.run_attempt) : NaN;
  if (!Number.isSafeInteger(run) || !Number.isSafeInteger(attempt))
    throw new Error('it names no build');
  return [run, attempt];
}

/** Returns the names that it wrote. */
export async function publish_installation_files(
  options: InstallationFilesOptions,
): Promise<string[]> {
  const { repository, release_tag, signal } = options;
  const fetcher = options.fetch ?? fetch;
  const api = release_api(repository);
  const authorization = { Authorization: `Bearer ${options.token}` };
  const call = async (method: string, url: string, body?: string): Promise<Response> => {
    const response = await fetcher(url, {
      method,
      body,
      signal,
      headers: {
        ...authorization,
        Accept: 'application/vnd.github+json',
        'Content-Type': 'application/json',
      },
    });
    if (!response.ok && !(method === 'GET' && response.status === 404)) {
      await response.body?.cancel();
      throw new Error(`GitHub refused ${method} ${new URL(url).pathname} (${response.status})`);
    }
    return response;
  };
  const record = async (response: Response): Promise<Record<string, unknown>> => {
    const value: unknown = response.ok ? await response.json() : null;
    if (!is_record(value)) throw new Error(`GitHub has no usable answer for ${response.url}`);
    return value;
  };
  const read_asset = async (id: number): Promise<string> => {
    const response = await fetch_release(
      fetcher,
      `${api}/releases/assets/${id}`,
      { ...authorization, Accept: 'application/octet-stream' },
      signal,
    );
    if (!response.ok) throw new Error(`GitHub refused the release file ${id} (${response.status})`);
    return response.text();
  };

  const release = await record(await call('GET', `${api}/releases/tags/${release_tag}`));
  let text = '';
  const published = await find_trusted_publication({
    repository,
    package: { system: 'linux', role: 'home' },
    read_page: async () => [release],
    read_proof: async (id) => JSON.parse((text = await read_asset(id))),
  });
  if (published === null) throw new Error(`${release_tag} is not a published server release`);
  const source_sha = (published.payload.source_run as Record<string, unknown>).source_sha as string;
  // An install cannot see the commit of a tag without the API, so nothing is written unless it is right.
  const { object } = await record(await call('GET', `${api}/git/ref/tags/${release_tag}`));
  if (!is_record(object) || object.type !== 'commit' || object.sha !== source_sha)
    throw new Error(`The tag ${release_tag} points to another commit than its publication`);

  const found = await call('GET', `${api}/releases/tags/${INSTALLATION_FILES_TAG}`);
  const holder = await record(
    found.ok
      ? found
      : await call(
          'POST',
          `${api}/releases`,
          JSON.stringify({
            tag_name: INSTALLATION_FILES_TAG,
            target_commitish: source_sha,
            name: 'Files for first installs',
            body: 'Regular Staff reads these files during a first install. This is not a version.',
            draft: false,
            prerelease: true,
            make_latest: 'false',
          }),
        ),
  );
  if (holder.prerelease !== true || holder.draft !== false)
    throw new Error(`The release ${INSTALLATION_FILES_TAG} must be a public pre-release`);
  const assets: Asset[] = [];
  for (let page = 1; ; page++) {
    const listed = (await (
      await call('GET', `${api}/releases/${holder.id}/assets?per_page=100&page=${page}`)
    ).json()) as Asset[];
    assets.push(...listed);
    if (listed.length < 100) break;
  }
  const remove = async (name: string) => {
    const old = assets.find((asset) => asset.name === name);
    if (old) await call('DELETE', `${api}/releases/assets/${old.id}`);
  };

  const written: string[] = [];
  const [run, attempt] = build_order(published.payload);
  for (const name of [`${source_sha}.json`, NEWEST_INSTALLATION_FILE]) {
    const current = assets.find((asset) => asset.name === name);
    if (current) {
      const stored = await read_asset(current.id);
      let order;
      try {
        order = build_order(JSON.parse(stored));
      } catch (cause) {
        throw new Error(`${name} is broken. Delete it from ${INSTALLATION_FILES_TAG}.`, { cause });
      }
      const [current_run, current_attempt] = order;
      if (current_run > run || (current_run === run && current_attempt >= attempt)) continue;
    }
    // The complete file gets its public name last, so nobody can read a part of it.
    const waiting = `waiting-${name}`;
    await remove(waiting);
    const uploaded = await record(
      await call(
        'POST',
        `https://uploads.github.com/repos/${repository}/releases/${holder.id}/assets?name=${waiting}`,
        text,
      ),
    );
    if (uploaded.state !== 'uploaded' || uploaded.size !== Buffer.byteLength(text))
      throw new Error(`GitHub did not store ${name} completely`);
    await remove(name);
    await call('PATCH', `${api}/releases/assets/${uploaded.id}`, JSON.stringify({ name }));
    written.push(name);
  }
  return written;
}

/**
 * No other test compares the four parts that choose a release. The installer script and the Mac
 * app read the same cases in their own tests.
 */
import { expect, test, vi } from 'vitest';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { isDeepStrictEqual } from 'node:util';
import { join } from 'node:path';
import { GitHubReleaseServerPackages } from '../../server_move/packages/github_releases.ts';
import { GitHubUpdateProvider } from '../updates/provider.ts';
import { LINUX_HOME, MAC_HOME } from './contracts.ts';
import { find_trusted_publication } from './published_releases.ts';
import {
  release_api,
  release_asset_number,
  RELEASE_REPOSITORY,
  signing_release_repository,
  UntrustedRelease,
} from './source.ts';
import { asset_redirects, fictional_release, release_cases } from './testing/published_releases.ts';

vi.mock('./configuration.ts', async (original) => ({
  ...(await original<object>()),
  ARCHIVE_MAX_COMPRESSED_BYTES: 16,
}));
const TARGETS = {
  linux_home: { system: 'linux', role: 'home' },
  darwin_home: { system: 'darwin', role: 'home' },
  darwin_executor: { system: 'darwin', role: 'executor' },
  linux_executor: { system: 'linux', role: 'executor' },
} as const;
const answer = (choice: Promise<{ artifact_id: number } | null>) =>
  choice.then(
    (chosen) => chosen?.artifact_id ?? 'none',
    (error: unknown) => {
      if (error instanceof UntrustedRelease) return 'refused';
      throw error;
    },
  );

/** GitHub refuses the pages after the first 1,000 releases. */
const list_page = (item: (typeof release_cases)[number], page: number) => {
  const releases = item.read_page(page);
  return releases === null ? new Response(null, { status: 422 }) : Response.json(releases);
};

async function server_answers(item: (typeof release_cases)[number]) {
  const found: Record<string, unknown> = {};
  for (const [name, target] of Object.entries(TARGETS))
    found[name] = await answer(
      find_trusted_publication({
        repository: RELEASE_REPOSITORY,
        package: target,
        revision: item.revision,
        read_page: async (page) => {
          const releases = item.read_page(page);
          if (releases === null) throw new Error('GitHub refuses page ' + page);
          return releases;
        },
        read_proof: async (id) => item.read_proof(id),
      }),
    );
  return found;
}
async function updater_answers(item: (typeof release_cases)[number]) {
  const api = 'https://api.github.com/repositories/1308911820/';
  const fetcher: typeof fetch = async (input) => {
    const url = new URL(String(input));
    expect(url.href.startsWith(api)).toBe(true);
    return url.pathname.endsWith('/releases')
      ? list_page(item, Number(url.searchParams.get('page')))
      : Response.json(item.read_proof(Number(url.pathname.split('/').at(-1))));
  };
  const found: Record<string, unknown> = {};
  for (const target of [LINUX_HOME, MAC_HOME]) {
    const updater = new GitHubUpdateProvider(RELEASE_REPOSITORY, null, { target, fetch: fetcher });
    found[`${target.system}_home`] = await answer(updater.available());
  }
  return found;
}

/** The move asks for one exact revision, so a case must name one or have only one release. */
async function move_answers(item: (typeof release_cases)[number], revision: string) {
  const found: Record<string, unknown> = {};
  const root = await mkdtemp(join(tmpdir(), 'panels-release-move-'));
  try {
    for (const platform of ['linux', 'darwin'] as const) {
      let chosen: number | null = null;
      const move = new GitHubReleaseServerPackages(RELEASE_REPOSITORY, null, async (input) => {
        const url = new URL(String(input));
        if (url.pathname.endsWith('/releases'))
          return list_page(item, Number(url.searchParams.get('page')));
        const id = Number(url.pathname.split('/').at(-1));
        if (id % 10 === 0) return Response.json(item.read_proof(id));
        chosen = id;
        return new Response('no ZIP');
      });
      const archive = join(root, `${platform}.tar.gz`);
      found[`${platform}_home`] = await move
        .download(platform, revision, archive, new AbortController().signal)
        .catch((error: unknown) => {
          if (chosen !== null) return chosen;
          if (error instanceof UntrustedRelease) return 'refused';
          if (error instanceof Error && error.message.startsWith('No ')) return 'none';
          throw error;
        });
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
  return found;
}

test('the server, its updater and the move give the answer of each shared case', async () => {
  const run = {
    GITHUB_REPOSITORY: 'example-owner/example-app',
    GITHUB_REPOSITORY_ID: '1308911820',
  };
  expect(release_api(signing_release_repository(run))).toBe(
    'https://api.github.com/repositories/1308911820',
  );
  for (const id of ['1308911821', undefined])
    expect(() => signing_release_repository({ ...run, GITHUB_REPOSITORY_ID: id })).toThrow(
      'official release repository',
    );
  const wrong: unknown[] = [];
  for (const item of release_cases) {
    const { linux_home, darwin_home } = item.answers;
    const server = await server_answers(item);
    if (!isDeepStrictEqual(server, item.answers)) wrong.push([item.name, 'server', server]);
    const revision = item.revision ?? (item.releases.length === 1 ? '1'.repeat(40) : null);
    if (revision !== null) {
      const move = await move_answers(item, revision);
      if (!isDeepStrictEqual(move, { linux_home, darwin_home }))
        wrong.push([item.name, 'move', move]);
    }
    if (item.revision !== undefined) continue;
    const updater = await updater_answers(item);
    if (!isDeepStrictEqual(updater, { linux_home, darwin_home }))
      wrong.push([item.name, 'updater', updater]);
  }
  expect(release_cases.length).toBeGreaterThan(0);
  expect(wrong).toEqual([]);
});

test('a redirect to HTTP and a too large download are refused, and another host gets no token', async () => {
  for (const { url, result } of asset_redirects) {
    const verify = () => release_asset_number(new URL(url));
    if (result === 'refused') expect(verify).toThrow('another repository');
    else expect(verify()).toBe(result === 'verified');
  }
  const root = await mkdtemp(join(tmpdir(), 'panels-release-redirect-'));
  try {
    const token = join(root, 'token');
    await writeFile(token, 'fictional');
    const revision = '1'.repeat(40);
    const { release, publication } = fictional_release({
      number: 1,
      published_at: '2026-12-20T00:00:00Z',
    });
    let body = 'package';
    let store = 'http://store.example/package.zip';
    const store_tokens: (string | null)[] = [];
    const fetcher: typeof fetch = async (input, options) => {
      const url = new URL(String(input));
      expect(options?.redirect).toBe('manual');
      const authorization = new Headers(options?.headers).get('authorization');
      if (url.host === 'store.example') {
        store_tokens.push(authorization);
        return new Response(body);
      }
      expect(authorization).toBe('Bearer fictional');
      if (url.pathname.endsWith('/releases')) return Response.json([release]);
      if (url.pathname.endsWith('/10')) return Response.json(publication);
      return new Response(null, { status: 302, headers: { location: store } });
    };
    const updater = new GitHubUpdateProvider(RELEASE_REPOSITORY, token, { fetch: fetcher });
    const move = new GitHubReleaseServerPackages(RELEASE_REPOSITORY, token, fetcher);
    const signal = new AbortController().signal;
    await expect(updater.download_artifact(11, join(root, 'a.zip'))).rejects.toThrow('HTTPS');
    await expect(move.download('linux', revision, join(root, 'b.tar.gz'), signal)).rejects.toThrow(
      'HTTPS',
    );
    expect(store_tokens).toEqual([]);

    store = asset_redirects.find(({ result }) => result === 'refused')!.url;
    await expect(updater.download_artifact(11, join(root, 'wrong.zip'))).rejects.toThrow(
      'another repository',
    );
    await expect(
      move.download('linux', revision, join(root, 'wrong.tar.gz'), signal),
    ).rejects.toThrow('another repository');

    store = 'https://store.example/package.zip';
    await updater.download_artifact(11, join(root, 'c.zip'));
    // The fictional package is no ZIP, so the move stops only after its download.
    await expect(move.download('linux', revision, join(root, 'd.tar.gz'), signal)).rejects.toThrow(
      /central directory/i,
    );
    expect(store_tokens).toEqual([null, null]);

    body = 'larger than the limit';
    await expect(updater.download_artifact(11, join(root, 'e.zip'))).rejects.toThrow('larger');
    await expect(move.download('linux', revision, join(root, 'f.tar.gz'), signal)).rejects.toThrow(
      'larger',
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

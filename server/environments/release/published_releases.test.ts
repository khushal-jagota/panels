/**
 * No other test compares the four parts that choose a release. The installer script and the Mac
 * app read the same cases in their own tests.
 */
import { expect, test, vi } from 'vitest';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { GitHubReleaseServerPackages } from '../../server_move/packages/github_releases.ts';
import { GitHubUpdateProvider } from '../updates/provider.ts';
import { LINUX_HOME, MAC_HOME } from './contracts.ts';
import { find_trusted_publication } from './published_releases.ts';
import { RELEASE_REPOSITORY, UntrustedRelease } from './source.ts';
import { fictional_release, release_cases } from './testing/published_releases.ts';
import type { ReleaseTarget } from './testing/published_releases.ts';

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

test.each(release_cases)('the server answers the shared case: $name', async (item) => {
  const read = {
    read_page: async (page: number) => item.read_page(page),
    read_proof: async (id: number) => item.read_proof(id),
  };
  const found: Record<string, unknown> = {};
  for (const [name, target] of Object.entries(TARGETS))
    found[name] = await answer(
      find_trusted_publication({
        repository: RELEASE_REPOSITORY,
        package: target,
        revision: item.revision,
        ...read,
      }),
    );
  expect(found).toEqual(item.answers);

  if (item.revision !== undefined) return;
  const api = 'https://api.github.com/repositories/1308911820/';
  const fetcher = vi.fn<typeof fetch>(async (input) => {
    const url = new URL(String(input));
    expect(url.href.startsWith(api)).toBe(true);
    return Response.json(
      url.pathname.endsWith('/releases')
        ? item.read_page(Number(url.searchParams.get('page')))
        : item.read_proof(Number(url.pathname.split('/').at(-1))),
    );
  });
  for (const target of [LINUX_HOME, MAC_HOME]) {
    const updater = new GitHubUpdateProvider(RELEASE_REPOSITORY, null, { target, fetch: fetcher });
    expect(await answer(updater.available())).toBe(
      item.answers[`${target.system}_home` as ReleaseTarget],
    );
  }
});

test('a redirect to HTTP is refused, and one to another host gets no token', async () => {
  const root = await mkdtemp(join(tmpdir(), 'panels-release-redirect-'));
  try {
    const token = join(root, 'token');
    await writeFile(token, 'fictional');
    const revision = '1'.repeat(40);
    const { release, publication } = fictional_release({
      number: 1,
      published_at: '2026-12-20T00:00:00Z',
    });
    let store = 'http://store.example/package.zip';
    const store_tokens: (string | null)[] = [];
    const fetcher: typeof fetch = async (input, options) => {
      const url = new URL(String(input));
      expect(options?.redirect).toBe('manual');
      const authorization = new Headers(options?.headers).get('authorization');
      if (url.host === 'store.example') {
        store_tokens.push(authorization);
        return new Response('package');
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

    store = 'https://store.example/package.zip';
    await updater.download_artifact(11, join(root, 'c.zip'));
    // The fictional package is no ZIP, so the move stops only after its download.
    await expect(move.download('linux', revision, join(root, 'd.tar.gz'), signal)).rejects.toThrow(
      /central directory/i,
    );
    expect(store_tokens).toEqual([null, null]);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

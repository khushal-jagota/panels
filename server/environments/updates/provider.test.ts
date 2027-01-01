import { afterEach, expect, test } from 'vitest';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { UpdateProviderUnavailable } from './contracts.ts';
import { GitHubUpdateProvider } from './provider.ts';
import { update_repository_configuration } from '../../core/config.ts';
import { MAC_HOME } from '../release/contracts.ts';
import type { RuntimeTarget } from '../release/contracts.ts';
import { RELEASE_REPOSITORY, TRUSTED_RELEASE_WORKFLOW } from '../release/source.ts';
import { parse_release } from './codec.ts';
import { SUPPORTED_UPDATE_SCHEMA_FLOOR } from './configuration.ts';
import { validate_release } from './service.ts';
const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});
const sha = 'a'.repeat(40),
  digest = 'b'.repeat(64);
function publication() {
  return {
    artifact_source: 'github-release',
    publication_run_id: 42,
    artifact_id: 21,
    archive_sha256: digest,
    schema_floor: SUPPORTED_UPDATE_SCHEMA_FLOOR,
    expires_at: null,
    source_run: {
      repository: 'owner/repo',
      source_sha: sha,
      event: 'push',
      ref: 'refs/heads/main',
      workflow_path: TRUSTED_RELEASE_WORKFLOW,
      workflow_ref: `owner/repo/${TRUSTED_RELEASE_WORKFLOW}@refs/heads/main`,
      run_id: '42',
      run_attempt: '1',
    },
    manifest: {
      app_sha: sha,
      source_digest: digest,
      artifact_digest: digest,
      runtime_contract: {
        version: 2,
        system: 'linux',
        architecture: 'x86_64',
        node_major: 22,
        minimum_node_version: '22.18.0',
        inventory_sha256: digest,
        platforms: [],
        cpu_features: [],
        external_libraries: [],
        external_executables: [],
      },
    },
    mac: {
      artifact_source: 'github-release',
      artifact_id: 22,
      archive_sha256: digest,
      archive_size: 3,
    },
    parts: {
      server: { app_sha: sha, artifact_digest: digest },
      screens: { sha256: digest },
      machines: { darwin: { archive_sha256: digest, build_id: null } },
    },
    compatibility: {
      ios: { minimum_build: 42 },
      desktop_shell: { minimum_bridge_version: 2 },
      machine: { minimum_protocol_version: 7, maximum_protocol_version: 8 },
      outbox_format: 5,
    },
  };
}
function release_entry() {
  return {
    draft: false,
    prerelease: false,
    html_url: `https://github.com/owner/repo/releases/tag/server-${sha}-42-1`,
    tag_name: `server-${sha}-42-1`,
    target_commitish: sha,
    published_at: '2026-11-24T01:00:00Z',
    assets: [
      { id: 20, name: 'publication.json' },
      { id: 21, name: 'app.zip' },
      { id: 22, name: 'mac.zip' },
    ],
  };
}
async function setup(
  {
    target,
    anonymous = false,
    repository: repository_name = 'owner/repo',
  }: { target?: RuntimeTarget; anonymous?: boolean; repository?: string } = {},
  payload = publication(),
  pages = [[release_entry()]],
  receipts = new Map([[20, payload]]),
) {
  const root = await mkdtemp(join(tmpdir(), 'panels-release-provider-'));
  roots.push(root);
  const token = join(root, 'token');
  if (!anonymous) await writeFile(token, 'secret');
  const repository = update_repository_configuration(
    {
      REGULAR_STAFF_UPDATE_REPOSITORY: repository_name,
      ...(anonymous ? {} : { REGULAR_STAFF_UPDATE_TOKEN_FILE: token }),
    },
    root,
  )!;
  const calls: string[] = [];
  const provider = new GitHubUpdateProvider(repository.repository, repository.token_file, {
    target,
    fetch: async (url, options) => {
      const path = new URL(String(url)).pathname;
      calls.push(path);
      expect(new Headers(options?.headers).get('authorization')).toBe(
        anonymous ? null : 'Bearer secret',
      );
      if (path.endsWith('/releases'))
        return Response.json(
          pages[Number(new URL(String(url)).searchParams.get('page')) - 1] ?? [],
        );
      const proof = /\/releases\/assets\/(\d+)$/.exec(path);
      if (proof && receipts.has(Number(proof[1]))) {
        expect(options?.headers).toHaveProperty('Accept', 'application/octet-stream');
        return Response.json(receipts.get(Number(proof[1])));
      }
      if (path.endsWith('/releases/assets/23')) return new Response('helper');
      if (path.endsWith('/actions/artifacts/7')) return Response.json({ expired: false });
      if (path.endsWith('/releases/assets/21') || path.endsWith('/actions/artifacts/7/zip'))
        return new Response('zip');
      throw new Error(`Unexpected request: ${path}`);
    },
  });
  return { provider, root, calls };
}
test.each([false, true])(
  'durable publication and its archive use the configured release reader (anonymous=%s)',
  async (anonymous) => {
    const { provider, root, calls } = await setup({ anonymous });
    const release = await provider.available();
    expect(release).not.toBeNull();
    expect(parse_release(JSON.parse(JSON.stringify(release)))).toEqual(release);
    expect(release?.mac?.artifact_source).toBe('github-release');
    expect(release?.parts?.machines.darwin?.build_id).toBeNull();
    expect(() => parse_release({ ...release, artifact_source: undefined })).toThrow('no expiry');
    // Risk: installed homes refuse a release record that lost this field.
    const { schema_floor: _removed, ...without_floor } = release!;
    expect(() => parse_release(without_floor)).toThrow('missing update field: schema_floor');
    expect(release?.compatibility).toEqual(publication().compatibility);
    validate_release(release!);
    await provider.download_artifact(release!.artifact_id, join(root, 'asset.zip'), undefined);
    expect(await readFile(join(root, 'asset.zip'), 'utf8')).toBe('zip');
    expect(calls.every((path) => !path.includes('/actions/'))).toBe(true);
    // Risk: a changed file reaches a Mac as the Messages helper.
    const with_helper = async (content: string) => {
      const archive_sha256 = createHash('sha256').update(content).digest('hex');
      const payload = { ...publication(), messages_helper: { artifact_id: 23, archive_sha256 } };
      return (await setup({ anonymous }, payload)).provider;
    };
    const signal = AbortSignal.timeout(10_000);
    const offered = await with_helper('helper');
    expect(await offered.available()).toEqual(release);
    expect(String(await offered.messages_helper(sha, signal))).toBe('helper');
    await expect((await with_helper('other')).messages_helper(sha, signal)).rejects.toThrow(
      'differs from its release',
    );
  },
);
test('a home with the old repository name saved finds and downloads a new release', async () => {
  const payload = publication();
  payload.source_run.repository = RELEASE_REPOSITORY;
  payload.source_run.workflow_ref = `${RELEASE_REPOSITORY}/${TRUSTED_RELEASE_WORKFLOW}@refs/heads/main`;
  const release_link = `https://github.com/${RELEASE_REPOSITORY}/releases/tag/${release_entry().tag_name}`;
  for (const repository of ['khushal-jagota/headroom', 'khushal-jagota/panels']) {
    const { provider, root, calls } = await setup({ repository }, payload, [
      [{ ...release_entry(), html_url: release_link }],
    ]);
    const release = await provider.available();
    expect(release?.artifact_id).toBe(21);
    await provider.download_artifact(release!.artifact_id, join(root, 'asset.zip'));
    expect(await readFile(join(root, 'asset.zip'), 'utf8')).toBe('zip');
    expect(calls.every((path) => path.startsWith('/repositories/1308911820/'))).toBe(true);
  }
});
test('a Darwin home selects its own archive and retains the joined Mac archive from its pinned publication', async () => {
  const base = publication();
  const payload = {
    ...base,
    mac_home: {
      artifact_id: 23,
      artifact_source: 'github-release',
      archive_sha256: 'c'.repeat(64),
      manifest: {
        ...base.manifest,
        runtime_contract: {
          version: 2,
          system: 'darwin',
          role: 'home',
          architecture: 'arm64',
          minimum_node_version: '22.18.0',
          minimum_os: '15.0',
          node_major: 22,
          inventory_sha256: digest,
          external_libraries: [],
        },
      },
    },
  };
  const entry = release_entry();
  entry.assets.push({ id: 23, name: 'mac-home.zip' });
  const { provider } = await setup(
    { target: MAC_HOME },
    payload,
    [[entry]],
    new Map([[20, payload]]),
  );
  expect(await provider.available(20)).toMatchObject({ artifact_id: 23, mac: base.mac });
  expect(await provider.available(21)).toBeNull();
});
test('selects the newest eligible publication across pages when GitHub lists the older release first', async () => {
  const older = release_entry();
  const newer_payload = publication();
  const newer_sha = 'c'.repeat(40);
  newer_payload.publication_run_id = 43;
  newer_payload.source_run.source_sha = newer_sha;
  newer_payload.source_run.run_id = '43';
  newer_payload.manifest.app_sha = newer_sha;
  newer_payload.parts.server.app_sha = newer_sha;
  const newer = {
    ...older,
    tag_name: `server-${newer_sha}-43-1`,
    target_commitish: newer_sha,
    published_at: '2026-11-24T03:00:00Z',
    assets: older.assets.map((asset) =>
      asset.name === 'publication.json' ? { ...asset, id: 30 } : asset,
    ),
  };
  const ignored = { ...older, tag_name: 'desktop-latest' };
  const { provider, calls } = await setup(
    {},
    publication(),
    [
      [older, ...Array.from({ length: 99 }, () => ignored)],
      [
        newer,
        {
          ...newer,
          draft: true,
          published_at: '2026-11-25T01:00:00Z',
          assets: [{ id: 40, name: 'publication.json' }],
        },
        {
          ...newer,
          prerelease: true,
          published_at: '2026-11-26T01:00:00Z',
          assets: [{ id: 50, name: 'publication.json' }],
        },
      ],
    ],
    new Map([
      [20, publication()],
      [30, newer_payload],
    ]),
  );
  expect(await provider.available()).toMatchObject({
    manifest: { app_sha: newer_sha },
    proof_artifact_id: 30,
    publication_run_id: 43,
  });
  expect(calls.filter((path) => path.endsWith('/releases'))).toHaveLength(2);
});
test('refuses untrusted release provenance', async () => {
  const payload = publication();
  payload.source_run.ref = 'refs/heads/staging';
  await expect((await setup({}, payload)).provider.available()).rejects.toThrow(
    'does not prove its source',
  );
});
test('a configured token that GitHub refuses does not fall back to an anonymous request', async () => {
  const root = await mkdtemp(join(tmpdir(), 'panels-release-auth-'));
  roots.push(root);
  const token_file = join(root, 'token');
  await writeFile(token_file, 'revoked');
  const requests: (string | null)[] = [];
  let answer: ResponseInit = { status: 401 };
  const provider = new GitHubUpdateProvider('owner/repo', token_file, {
    fetch: async (_url, options) => {
      requests.push(new Headers(options?.headers).get('authorization'));
      return new Response(null, answer);
    },
  });
  await expect(provider.available()).rejects.toThrow('refused');
  expect(requests).toEqual(['Bearer revoked']);
  // Risk: the home hides a refusal that will not pass, or shows one that will.
  for (const [refusal, may_pass] of [
    [{ status: 401 }, false],
    [{ status: 404 }, false],
    [{ status: 403 }, false],
    [{ status: 403, headers: { 'x-ratelimit-remaining': '0' } }, true],
    [{ status: 429 }, true],
    [{ status: 502 }, true],
  ] as const) {
    answer = refusal;
    for (const read of [
      () => provider.available(),
      () => provider.download_artifact(21, join(root, 'asset.zip')),
    ]) {
      const error = await read().catch((reason: unknown) => reason);
      expect(error).toBeInstanceOf(Error);
      expect(error instanceof UpdateProviderUnavailable, JSON.stringify(refusal)).toBe(may_pass);
    }
  }
  requests.length = 1;
  await rm(token_file);
  await expect(provider.available()).rejects.toThrow();
  expect(requests).toHaveLength(1);
});

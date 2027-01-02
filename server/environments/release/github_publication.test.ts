/**
 * Risk: server publication steals desktop latest, or exposes a manifest before all checked assets
 * exist. The files for first installs go back to an older release, or are public in part.
 */
import { expect, test, vi } from 'vitest';
import { createHash } from 'node:crypto';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parse } from 'yaml';
import { publish_github_release } from './github_publication.ts';
import { INSTALLATION_FILES_TAG, publish_installation_files } from './installation_files.ts';
import { RELEASE_REPOSITORY } from './source.ts';
import { fictional_release } from './testing/published_releases.ts';

async function fixture(historical = false, internal = false) {
  const root = await mkdtemp(join(tmpdir(), 'github-publication-'));
  await mkdir(join(root, 'inputs'));
  await mkdir(join(root, 'receipt'));
  const sha = 'a'.repeat(40);
  const main_sha = 'f'.repeat(40);
  const source_run = {
    repository: 'owner/repo',
    source_sha: sha,
    event: 'push',
    ref: 'refs/heads/main',
    workflow_path: '.github/workflows/publish-typescript-release.yml',
    workflow_ref: 'owner/repo/.github/workflows/publish-typescript-release.yml@refs/heads/main',
    run_id: '10',
    run_attempt: '2',
  };
  const names = [
    'app.zip',
    'mac.zip',
    'linux-executor.zip',
    'mac-home.zip',
    'build.zip',
    'mac-home-build.zip',
    ...(historical ? ['machine-compatibility-linux.zip', 'machine-compatibility-darwin.zip'] : []),
  ];
  const artifacts = [];
  for (const [index, name] of names.entries()) {
    await writeFile(join(root, 'inputs', name), name);
    artifacts.push({
      id: index + 1,
      name: name === 'build.zip' ? 'panels-publication-build' : 'panels-' + name.slice(0, -4),
      digest: 'sha256:' + createHash('sha256').update(name).digest('hex'),
    });
  }
  await writeFile(join(root, 'receipt/messages-helper.tar.gz'), 'helper');
  const receipt = {
    publication_run_id: 10,
    artifact_id: 1,
    manifest: { app_sha: sha },
    parts: {
      server: { app_sha: sha, artifact_digest: 'b'.repeat(64) },
      screens: { sha256: 'c'.repeat(64) },
      machines: { 'darwin-arm64': { archive_sha256: 'd'.repeat(64), build_id: null } },
    },
    compatibility: {
      ios: { minimum_build: 42 },
      desktop_shell: { minimum_bridge_version: 2 },
      machine: { minimum_protocol_version: 7, maximum_protocol_version: 8 },
      outbox_format: 5,
    },
    mac: { artifact_id: 2 },
    linux_executor: { artifact_id: 3 },
    mac_home: { artifact_id: 4 },
    messages_helper: {
      archive_sha256: createHash('sha256').update('helper').digest('hex'),
      archive_size: 6,
    },
    expires_at: '2000-01-01T00:00:00Z',
  };
  await writeFile(join(root, 'receipt/publication.json'), JSON.stringify(receipt));
  await writeFile(
    join(root, 'receipt/publication-audit.json'),
    JSON.stringify({
      source_run,
      release_checks: historical ? ['machine-compatibility'] : [],
      publishing_run: { ...source_run, source_sha: main_sha },
      ios_review: internal
        ? {
            internal_testflight: {
              group: 'Team',
              build: 42,
              expires_at: '2027-01-03T00:00:00Z',
              read_at: '2027-01-01T12:00:00Z',
              external_groups: [{ name: 'Public', testers: 0 }],
            },
          }
        : {
            external_testflight: {
              group: 'Panels beta',
              build: 42,
              expires_at: '2099-01-01T00:00:00Z',
            },
          },
      artifacts,
    }),
  );
  return { root, sha, main_sha, receipt };
}

async function permanentAssets(historical: boolean) {
  const { root, sha, main_sha, receipt } = await fixture(historical);
  const requests: { method: string; url: string; body: Record<string, unknown> }[] = [];
  const uploaded = new Map<string, { id: number; bytes: string }>();
  const desktop = 'desktop-v1';
  let latest = desktop;
  let published = false;
  const tag = `server-${sha}-10-2`;
  try {
    const url = await publish_github_release({
      repository: 'owner/repo',
      source_sha: main_sha,
      publication_directory: root,
      token: 'secret',
      signal: AbortSignal.timeout(10_000),
      fetch: (async (input, init) => {
        const url = String(input),
          method = init!.method!;
        if (method === 'POST' && url.includes('/assets?')) {
          const name = new URL(url).searchParams.get('name')!;
          expect(published).toBe(false);
          const blob = init!.body as Blob;
          const bytes = await blob.text();
          const id = 100 + uploaded.size;
          uploaded.set(name, { id, bytes });
          return Response.json({
            id,
            name,
            size: blob.size,
            digest: 'sha256:' + createHash('sha256').update(bytes).digest('hex'),
          });
        }
        const body = JSON.parse(init!.body as string);
        requests.push({ method, url, body });
        if (body.make_latest !== 'false') latest = tag;
        if (method === 'POST') {
          expect(body).toMatchObject({
            draft: true,
            make_latest: 'false',
            target_commitish: sha,
            tag_name: tag,
          });
          return Response.json({ id: 55 });
        }
        expect(uploaded.has('publication.json')).toBe(true);
        published = true;
        return Response.json({ draft: false, tag_name: tag });
      }) as typeof fetch,
    });
    expect(url).toBe(`https://github.com/owner/repo/releases/tag/${tag}`);
    expect(latest).toBe(desktop);
    expect(requests.map(({ method, body }) => [method, body.make_latest])).toEqual([
      ['POST', 'false'],
      ['PATCH', 'false'],
    ]);
    const durable = JSON.parse(uploaded.get('publication.json')!.bytes);
    expect(durable.compatibility).toEqual(receipt.compatibility);
    expect(durable).toMatchObject({
      artifact_source: 'github-release',
      expires_at: null,
      parts: receipt.parts,
      artifact_id: uploaded.get('app.zip')!.id,
      artifact_size: 'app.zip'.length,
      publishing_run: { source_sha: main_sha },
      source_run: { source_sha: sha, run_id: '10', run_attempt: '2' },
    });
    for (const [part, name] of [
      ['mac', 'mac.zip'],
      ['linux_executor', 'linux-executor.zip'],
      ['mac_home', 'mac-home.zip'],
    ])
      expect(durable[part!]).toMatchObject({
        artifact_source: 'github-release',
        artifact_id: uploaded.get(name!)!.id,
        artifact_size: name!.length,
      });
    expect(durable.messages_helper).toEqual({
      ...receipt.messages_helper,
      artifact_source: 'github-release',
      artifact_id: uploaded.get('messages-helper.tar.gz')!.id,
      artifact_size: 6,
    });
    return [...uploaded.keys()];
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

/** GitHub with the given releases, and the permanent release that the publisher makes. */
function installation_files_host(numbers: readonly number[]) {
  const releases = numbers.map((number) =>
    fictional_release({ number, published_at: '2026-12-20T00:00:00Z' }),
  );
  const files = new Map<number, { name: string; text: string }>();
  const changes: string[] = [];
  let next_id = 1000;
  const tags = new Map(releases.map(({ release }) => [release.tag_name, release.target_commitish]));
  let holder: Record<string, unknown> | null = null;
  const fetcher = (async (input, init) => {
    const url = new URL(String(input)),
      method = init!.method!,
      last = url.pathname.split('/').at(-1)!;
    if (method === 'POST' && url.hostname === 'uploads.github.com') {
      const name = url.searchParams.get('name')!,
        text = init!.body as string,
        id = next_id++;
      files.set(id, { name, text });
      changes.push(`upload ${name}`);
      return Response.json({ id, name, state: 'uploaded', size: text.length });
    }
    if (method === 'POST') {
      holder = { id: 9, ...JSON.parse(init!.body as string) };
      return Response.json(holder);
    }
    if (method === 'DELETE') {
      changes.push(`delete ${files.get(Number(last))!.name}`);
      files.delete(Number(last));
      return new Response(null, { status: 204 });
    }
    if (method === 'PATCH') {
      const file = files.get(Number(last))!;
      file.name = JSON.parse(init!.body as string).name;
      changes.push(`name ${file.name}`);
      return Response.json(file);
    }
    if (last === 'assets') return Response.json([...files].map(([id, { name }]) => ({ id, name })));
    if (url.pathname.includes('/git/ref/tags/'))
      return Response.json({ object: { type: 'commit', sha: tags.get(last) } });
    if (url.pathname.includes('/releases/assets/')) {
      const file = files.get(Number(last));
      if (file) return new Response(file.text);
      return Response.json(releases[numbers.indexOf(Number(last) / 10)]!.publication);
    }
    if (last === INSTALLATION_FILES_TAG)
      return holder ? Response.json(holder) : new Response('{}', { status: 404 });
    return Response.json(releases.find(({ release }) => release.tag_name === last)!.release);
  }) as typeof fetch;
  return {
    changes,
    tags,
    holder: () => holder,
    named: (name: string) => {
      const text = [...files.values()].find((file) => file.name === name)?.text;
      return text === undefined ? undefined : JSON.parse(text).manifest.app_sha[0];
    },
    publish: (number: number) =>
      publish_installation_files({
        repository: RELEASE_REPOSITORY,
        release_tag: releases[numbers.indexOf(number)]!.release.tag_name as string,
        token: 'secret',
        signal: AbortSignal.timeout(10_000),
        fetch: fetcher,
      }),
  };
}

test('historical checks add only their evidence, desktop stays latest and first installs never go back', async () => {
  const packages = [
    'app.zip',
    'mac.zip',
    'linux-executor.zip',
    'mac-home.zip',
    'messages-helper.tar.gz',
    'build.zip',
    'mac-home-build.zip',
  ];
  const receipts = ['publication-audit.json', 'publication-actions.json', 'publication.json'];
  expect(await permanentAssets(false)).toEqual([...packages, ...receipts]);
  expect(await permanentAssets(true)).toEqual([
    ...packages,
    'machine-compatibility-linux.zip',
    'machine-compatibility-darwin.zip',
    ...receipts,
  ]);
  const workflow = parse(
    await readFile(
      new URL('../../../.github/workflows/publish-typescript-release.yml', import.meta.url),
      'utf8',
    ),
  );
  expect(workflow.permissions.contents).toBe('read');
  expect(workflow.jobs.receipt.permissions.contents).toBe('write');
  expect(workflow.jobs['installation-files'].needs).toBe('receipt');
  const host = installation_files_host([1, 2, 3]);
  const [first, second, third] = ['1', '2', '3'].map((digit) => `${digit.repeat(40)}.json`);
  const placed = (name: string) => [`upload waiting-${name}`, `name ${name}`];
  expect(await host.publish(2)).toEqual([second, 'newest.json']);
  expect(host.changes.splice(0)).toEqual([...placed(second!), ...placed('newest.json')]);
  expect(host.holder()).toMatchObject({ prerelease: true, draft: false, make_latest: 'false' });
  // The older build publishes later. A repeated run changes nothing.
  expect(await host.publish(1)).toEqual([first]);
  expect(await host.publish(2)).toEqual([]);
  expect(host.named('newest.json')).toBe('2');
  host.changes.length = 0;
  await host.publish(3);
  expect(host.changes).toEqual([
    ...placed(third!),
    'upload waiting-newest.json',
    'delete newest.json',
    'name newest.json',
  ]);
  expect(host.named('newest.json')).toBe('3');
  const moved = installation_files_host([1]);
  for (const tag of moved.tags.keys()) moved.tags.set(tag, 'f'.repeat(40));
  await expect(moved.publish(1)).rejects.toThrow('points to another commit');
  expect(moved.changes).toEqual([]);
  const steps = workflow.jobs.receipt.steps;
  expect(steps.at(-1).run).toContain('github_publication_main.ts');
  expect(steps.at(-2).with.name).toBe('panels-publication-proof');
});

test('a changed ZIP or stale TestFlight reading keeps the release in draft', async () => {
  const { root, main_sha, sha } = await fixture(false, true);
  const now = Date.parse('2027-01-02T00:00:00Z');
  const clock = vi.spyOn(Date, 'now').mockReturnValue(now);
  const methods: string[] = [];
  try {
    await writeFile(join(root, 'inputs/mac.zip'), 'different bytes');
    const publish = () =>
      publish_github_release({
        repository: 'owner/repo',
        source_sha: main_sha,
        publication_directory: root,
        token: 'secret',
        signal: AbortSignal.timeout(10_000),
        fetch: (async (input, init) => {
          methods.push(init!.method!);
          if (init!.method === 'PATCH')
            return Response.json({ draft: false, tag_name: `server-${sha}-10-2` });
          if (!String(input).includes('/assets?')) return Response.json({ id: 55 });
          const name = new URL(String(input)).searchParams.get('name')!;
          if (name === 'publication.json') clock.mockReturnValue(Date.now() + 1000);
          const blob = init!.body as Blob;
          const bytes = await blob.text();
          return Response.json({
            id: 100,
            name,
            size: blob.size,
            digest: 'sha256:' + createHash('sha256').update(bytes).digest('hex'),
          });
        }) as typeof fetch,
      });
    await expect(publish()).rejects.toThrow('differs from checked Actions artifact');
    expect(methods).toEqual(['POST', 'POST']);
    await writeFile(join(root, 'inputs/mac.zip'), 'mac.zip');
    await expect(publish()).rejects.toThrow(/Refresh the TestFlight reading/);
    expect(methods).not.toContain('PATCH');
    clock.mockReturnValue(now - 1000);
    // Both files passed, but the wrong report cannot stand in for the Linux build.
    await writeFile(join(root, 'inputs/build.zip'), 'mac-home-build.zip');
    await expect(publish()).rejects.toThrow('differs from checked Actions artifact');
    expect(methods).not.toContain('PATCH');
    await writeFile(join(root, 'inputs/build.zip'), 'build.zip');
    clock.mockReturnValue(now - 1000);
    await publish();
    expect(methods.at(-1)).toBe('PATCH');
  } finally {
    clock.mockRestore();
    await rm(root, { recursive: true, force: true });
  }
});

test('staging checks installation before merge and runs suites after merge', async () => {
  async function workflow(name: string) {
    return parse(
      await readFile(new URL(`../../../.github/workflows/${name}.yml`, import.meta.url), 'utf8'),
    );
  }
  const server = await workflow('typescript-backend-server');
  const proof = server.jobs.server.steps.find((step: { id?: string }) => step.id === 'proof');
  expect(proof.if).toContain("inputs.scope == 'all'");
  const release = await workflow('publish-typescript-release');
  const staging = await workflow('typescript-backend');
  for (const event of ['pull_request', 'push']) {
    expect(release.on[event].branches).toEqual(['main']);
  }
  const install = await workflow('first-install-check');
  expect(install.on.pull_request.branches).toEqual(['staging']);
  expect(install.jobs.result.needs).toEqual(expect.arrayContaining(['select', 'linux', 'mac']));
  expect(staging.on.pull_request.branches).not.toContain('staging');
  expect(staging.on.push.branches).toContain('staging');
  expect(staging.jobs['server-suite'].uses).toEqual(release.jobs['server-suite'].uses);
  expect(staging.jobs['web-tests'].uses).toEqual(release.jobs['web-suite'].uses);
  expect(staging.jobs.browser.if).toBe("github.event_name != 'pull_request'");
  expect(release.on.pull_request.types).toContain('edited');
  const choices = [
    'linux-upgrade',
    'mac-upgrade',
    'mac-join',
    'first-install-linux',
    'first-install-mac',
    'machine-compatibility-linux',
    'machine-compatibility-darwin',
    'web-suite',
    'server-suite',
  ];
  expect(release.jobs['release-gate'].needs).toEqual(expect.arrayContaining(choices));
  for (const job of choices) {
    expect(release.jobs[job].needs).toContain('inventory');
    expect(release.jobs[job].if).toContain(`'${job.replace(/-(linux|darwin|mac)$/, '')}'`);
  }
  // Each half must start without the other system's package.
  expect(release.jobs['machine-compatibility-linux'].needs).toEqual([
    'inventory',
    'linux-executor',
  ]);
  expect(release.jobs['machine-compatibility-darwin'].needs).toEqual(['inventory', 'mac']);
  expect(release.jobs['first-install-linux'].needs).toEqual([
    'inventory',
    'linux',
    'linux-executor',
  ]);
  expect(release.jobs['first-install-mac'].needs).toEqual(['inventory', 'mac']);
  expect(release.jobs.receipt.needs).toEqual(['select', 'sign']);
  expect(release.jobs.inventory.if).toContain("github.event_name != 'push'");
  expect(staging.jobs['mac-upgrade']).toBeUndefined();
  // GitHub has few free Macs, and a release waits for the same ones.
  const desktop = await workflow('desktop');
  const nightly = await workflow('desktop-staging');
  expect(staging.jobs.desktop).toBeUndefined();
  expect(desktop.on.pull_request.branches).not.toContain('staging');
  // A close run would replace the latest qualification that publication must verify.
  expect(release.on.pull_request.types).not.toContain('closed');
  const cancelOnClose = [
    staging,
    desktop,
    await workflow('typecheck'),
    await workflow('xcode-compilation-cache'),
    await workflow('development-tools'),
  ];
  for (const flow of cancelOnClose) {
    expect(flow.on.pull_request.types).toContain('closed');
  }
  for (const flow of [release, ...cancelOnClose]) {
    expect(flow.concurrency.group).toContain('github.event.pull_request.number');
    expect(flow.concurrency['cancel-in-progress']).toBeTruthy();
  }
  expect(desktop.on.push.branches).toEqual(['main']);
  expect(nightly.on.push.paths).toEqual([
    'desktop/**',
    '.github/workflows/desktop.yml',
    '.github/workflows/desktop-checks.yml',
    '.github/workflows/desktop-staging.yml',
  ]);
  expect(desktop.jobs.publish.needs).toEqual(['app-checks', 'signed-mac-app']);
});

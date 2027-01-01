import { createHash } from 'node:crypto';
import {
  chmod,
  link,
  mkdir,
  mkdtemp,
  readFile,
  rename,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { expect, test } from 'vitest';
import { AppValidationError } from './contracts.ts';
import type { RuntimeContract } from './contracts.ts';
import { os_release_values, verify_runtime_host_facts } from './logic/host.ts';
import { MINIMUM_GLIBC, SUPPORTED_PLATFORMS } from '../updates/logic/runtime_contract.ts';
import { digest_app_artifact, validate_app_manifest, validate_app_tree } from './identity.ts';
import { create_app_archive } from './archive.ts';
import { ArchiveMembers } from './logic/archive_members.ts';
import { gunzipSync } from 'node:zlib';
import { Header } from 'tar';

async function release_fixture(root: string) {
  const file = async (name: string, text: string, mode = 0o644) => {
    await mkdir(dirname(join(root, name)), { recursive: true });
    await writeFile(join(root, name), text, { mode });
  };
  const inventory = '{"files":[]}\n';
  const contract = {
    version: 2,
    system: 'linux',
    architecture: 'x86_64',
    platforms: [{ distribution: 'debian', version: '14', minimum_glibc: '2.45' }],
    node_major: 24,
    minimum_node_version: '24.1.0',
    cpu_features: ['sse2'],
    external_libraries: ['libc.so.6'],
    external_executables: ['node'],
    inventory_sha256: createHash('sha256').update(inventory).digest('hex'),
    added_by_a_later_version: true,
  };
  await file('runtime/inventory.json', inventory);
  await file('runtime/contract.json', JSON.stringify(contract));
  for (const name of ['bin/panels', 'bin/panels-launcher']) await file(name, '#!/bin/sh\n', 0o755);
  await file(
    'manifest.json',
    JSON.stringify({
      format: 'panels-app-v1',
      app_sha: 'a'.repeat(40),
      source_digest: 'b'.repeat(64),
      artifact_digest: 'c'.repeat(64),
      runtime_contract: contract,
    }),
  );
  return { file, contract };
}

// On 18 Nov 2026 an old server refused a release that deleted a file the old code listed.
test('a release that lacks this version’s files and constants still validates', async () => {
  const root = await mkdtemp(join(tmpdir(), 'panels-identity-'));
  try {
    const { contract, file } = await release_fixture(root);
    const validate = () =>
      validate_app_manifest(join(root, 'manifest.json'), {
        require_runtime: true,
        verify_artifact_digest: false,
      });
    expect((await validate()).runtime_contract).toEqual(contract);

    // Risk: a home installs on a system without its own entry, and can then never update.
    const systems = JSON.parse(
      await readFile(new URL('./testing/linux_systems.json', import.meta.url), 'utf8'),
    ) as { os_release: string[]; glibc: string }[];
    const old_contract = { ...contract, platforms: [...SUPPORTED_PLATFORMS] } as RuntimeContract;
    const admitted = (candidate: RuntimeContract) =>
      systems.flatMap(({ os_release, glibc }) => {
        const { ID = '', VERSION_ID = '' } = os_release_values(os_release.join('\n'));
        try {
          verify_runtime_host_facts(candidate, {
            system: 'linux',
            architecture: 'x86_64',
            distribution: ID,
            version: VERSION_ID,
            glibc,
            feature_sets: [['sse2']],
          });
          return [ID];
        } catch (error) {
          expect(error).toBeInstanceOf(AppValidationError);
          return [];
        }
      });
    expect(admitted({ ...old_contract, minimum_glibc: MINIMUM_GLIBC } as RuntimeContract)).toEqual([
      'ubuntu',
      'debian',
      'fedora',
      'linuxmint',
      'pop',
      'zorin',
      'arch',
    ]);
    expect(admitted(old_contract)).toEqual(['ubuntu', 'debian', 'fedora']);
    await rm(join(root, 'bin/panels-launcher'));
    await expect(validate()).rejects.toThrow('runtime file is missing: bin/regular-staff-launcher');
    // A later release has only the new names.
    await rename(join(root, 'bin/panels'), join(root, 'bin/staff'));
    await file('bin/regular-staff-launcher', '#!/bin/sh\n', 0o755);
    const manifest = join(root, 'manifest.json');
    await writeFile(
      manifest,
      (await readFile(manifest, 'utf8')).replace('panels-app-v1', 'regular-staff-app-v1'),
    );
    expect((await validate()).app_sha).toBe('a'.repeat(40));

    // During an update, the old and the new version hash the same package and compare.
    const app = join(root, 'other');
    await mkdir(join(app, 'a/empty'), { recursive: true });
    for (const name of ['a/z', 'a.b', 'B', 'é', '𝒳', '\uff5e'])
      await writeFile(join(app, name), 'text of ' + name);
    await symlink('../B', join(app, 'a/file'));
    await symlink('a', join(app, 'folder'));
    const text = (name: string) => `${name}\0text of ${name}\0`;
    const link_to = (name: string, target: string) => `${name}\0SYMLINK\0${target}\0`;
    expect(await digest_app_artifact(app)).toBe(
      createHash('sha256')
        .update(
          text('B') +
            link_to('a/file', '../B') +
            text('a/z') +
            text('a.b') +
            link_to('folder', 'a') +
            text('é') +
            text('\uff5e') +
            text('𝒳'),
        )
        .digest('hex'),
    );
    await validate_app_tree(app);
    await symlink('../../../bin', join(app, 'a/empty/out'));
    await expect(validate_app_tree(app)).rejects.toThrow('a symlink outside its root');
    await rm(join(app, 'a/empty/out'));
    await chmod(join(app, 'a/empty'), 0);
    for (const read of [validate_app_tree, digest_app_artifact])
      await expect(read(app)).rejects.toThrow('EACCES');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

// Historical machine readers reject TAR Link entries, and pinned provider installs can share an
// inode.
test('app archives write both shared-inode paths as regular files with complete bytes', async () => {
  const parent = await mkdtemp(join(tmpdir(), 'panels-archive-links-'));
  const root = join(parent, 'app'),
    archive = join(parent, 'app.tar.gz');
  try {
    const { file } = await release_fixture(root);
    const bytes = '#!/bin/sh\nprintf provider\n';
    await file('server/claude', bytes, 0o755);
    await link(join(root, 'server/claude'), join(root, 'server/claude-copy'));
    const manifest = JSON.parse(await readFile(join(root, 'manifest.json'), 'utf8'));
    manifest.artifact_digest = await digest_app_artifact(root);
    await file('manifest.json', JSON.stringify(manifest));
    await create_app_archive(root, archive);
    const bodies = new Map<string, Buffer[]>();
    const members = new ArchiveMembers('extraction', (entry, member) => {
      if (member.path.startsWith('server/claude')) {
        bodies.set(member.path, []);
        entry.on('data', (chunk: Buffer) => bodies.get(member.path)!.push(chunk));
      }
    });
    members.feed(gunzipSync(await readFile(archive)));
    members.finish();
    expect(
      members.members
        .filter((member) => member.path.startsWith('server/claude'))
        .map(({ type }) => type),
    ).toEqual(['File', 'File']);
    expect([...bodies.values()].map((chunks) => Buffer.concat(chunks).toString())).toEqual([
      bytes,
      bytes,
    ]);
    // A refused machine package names its own system.
    for (const [platform, system] of [
      ['darwin', 'Mac'],
      ['linux', 'Linux'],
    ] as const) {
      const unsafe = Buffer.alloc(1536);
      new Header({ path: '../outside', mode: 0o644, size: 0, type: 'File' }).encode(unsafe);
      expect(() => new ArchiveMembers('mac-inspection', undefined, platform).feed(unsafe)).toThrow(
        `The ${system} runtime contains an invalid path.`,
      );
    }
  } finally {
    await rm(parent, { recursive: true, force: true });
  }
});

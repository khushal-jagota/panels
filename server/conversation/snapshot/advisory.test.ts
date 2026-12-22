import { expect, test } from 'vitest';
import { built_in_driver_of } from '../../drivers/built_in_manifests.ts';
import { local_action } from './contracts.ts';
import { RecordingBackendProbeEnvironment } from './recording_environment.ts';
import { update_advisory, updates_beside_active_files } from './advisory.ts';

// A launcher can change from a versioned binary to a package in another prefix.
// A change of manager must also change whether the updater waits for an idle backend.
test('a symlink selects the updater and the active-file policy for this installation', async () => {
  const environment = new RecordingBackendProbeEnvironment();
  const executable = '/synthetic/.local/bin/claude';
  const recipe = built_in_driver_of('claude')!.manifest.status_recipe;
  const read = async (target: string) => {
    environment.real_paths.set(executable, target);
    return (await update_advisory(recipe, executable, '1.0.0', environment))!;
  };
  const native = await read('/synthetic/.local/share/claude/versions/1.0.0');
  expect(native.update_command).toEqual([executable, 'update']);
  expect(updates_beside_active_files(native)).toBe(true);
  const prefix = '/synthetic/Node tools';
  const npm = prefix + '/lib/node_modules/@anthropic-ai/claude-code/bin/claude.exe';
  expect((await read(npm)).update_command).toBeNull();
  environment.writable_prefixes.add(prefix);
  const managed = await read(npm);
  expect(managed.update_command).toEqual([
    'npm',
    'install',
    '--global',
    '--prefix',
    prefix,
    '@anthropic-ai/claude-code@latest',
  ]);
  expect(updates_beside_active_files(managed)).toBe(false);
  expect((await read(prefix + '/lib/node_modules/unrelated/bin/claude')).update_command).toBeNull();
  expect(
    (await read('/project/node_modules/@anthropic-ai/claude-code/bin/claude.exe')).update_command,
  ).toBeNull();
  expect(environment.registry_lookups).toEqual(['@anthropic-ai/claude-code']);
  const local = ['/custom/installer', 'update'];
  Object.assign(environment, { site_updater: () => local });
  const admin = await read('/site/unknown/tool');
  expect(admin[local_action]).toEqual({ command: local });
  expect(JSON.stringify(admin)).not.toContain(local[0]);
  environment.writable_prefixes.clear();
  Object.assign(environment, {
    install_bundled: () => {
      throw new Error('probes never install');
    },
  });
  expect(updates_beside_active_files(await read(npm))).toBe(true);
  expect(environment.commands).toEqual([]);
});

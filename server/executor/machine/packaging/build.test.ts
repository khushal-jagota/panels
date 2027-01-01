/** Structural inputs only. These fixtures are not executable Darwin artifacts. */
import { execFileSync } from 'node:child_process';
import { MAC_STAFF_CONSOLE } from '../../../installation/commands.ts';
import { expect, test } from 'vitest';
import { chmod, cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { ArchiveMembers } from '../../../environments/release/logic/archive_members.ts';
import { archive_mac_runtime, complete_mac_runtime } from './build.ts';
import { extract_publication_archive } from './publication_main.ts';
import { digest_machine_build } from '../../../environments/release/machine_identity.ts';
import { mac_installation_assets, mac_launcher_bundle } from '../platform.ts';

test('Mac package carries every file that it is given and the shared launcher, no account path, and refuses a non-Darwin Node', async () => {
  const root = await mkdtemp(join(tmpdir(), 'mac-package-'));
  const source = join(root, 'source'),
    node = join(root, 'node'),
    modules = join(source, 'server/node_modules');
  const put = async (path: string, content: string | Uint8Array) => {
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, content);
  };
  const native = Buffer.alloc(32);
  native.writeUInt32LE(0xfeedfacf);
  native.writeUInt32LE(0x100000c, 4);
  try {
    const dependencies = {
      koffi: '3.3.7',
      'better-sqlite3': '13.1.1',
      '@anthropic-ai/claude-agent-sdk': '0.3.316',
    };
    await put(
      join(source, 'server/package.json'),
      JSON.stringify({ dependencies, type: 'module' }),
    );
    const wire_schema = '{"fixture":"native wire schema bytes"}\n';
    await put(join(source, 'server/executor/wire.schema.json'), wire_schema);
    await put(join(source, 'server/executor/mac/entrypoint.ts'), '// structural fixture');
    // No build step names these folders, so a list of folders would drop them.
    const given = ['.new-folder/read-later.json', 'new-folder/image.png', 'web/dist/index.html'];
    for (const path of given) await put(join(source, path), path);
    await put(join(node, 'bin/node'), native);
    await chmod(join(node, 'bin/node'), 0o755);
    await put(join(node, 'LICENSE'), 'fixture');
    await put(
      join(node, 'include/node/node_version.h'),
      '#define NODE_MAJOR_VERSION 26\n#define NODE_MINOR_VERSION 1\n#define NODE_PATCH_VERSION 0\n',
    );
    for (const [name, version] of Object.entries(dependencies))
      await put(join(modules, name, 'package.json'), JSON.stringify({ name, version }));
    await put(join(modules, 'better-sqlite3/prebuilds/darwin-arm64.node'), native);
    await put(join(modules, '@koromix/koffi-darwin-arm64/darwin_arm64/koffi.node'), native);
    const launcher_app = join(root, 'launcher/Regular Staff Computer.app');
    await put(join(launcher_app, 'Contents/Info.plist'), mac_launcher_bundle().info_plist);
    await put(join(launcher_app, 'Contents/MacOS/Regular Staff Computer'), native);
    await chmod(join(launcher_app, 'Contents/MacOS/Regular Staff Computer'), 0o755);
    const helper_app = join(root, 'launcher/Regular Staff Messages Helper.app');
    await put(join(helper_app, 'Contents/MacOS/MessagesHelper'), native);
    const options = { node_distribution: node, revision: '1'.repeat(40), launcher_app };
    const build = async (name: string) => {
      const output = join(root, name),
        runtime = join(output, 'runtime');
      await cp(source, runtime, { recursive: true });
      return archive_mac_runtime(
        output,
        options.revision,
        await complete_mac_runtime(runtime, options),
      );
    };
    // The manual console of an updated Mac still starts the supervisor installed at join.
    const manual = join(root, 'manual console');
    await put(join(manual, 'panels'), '#!/bin/sh\necho "Usage: panels $*"\n');
    await put(join(manual, 'staff'), MAC_STAFF_CONSOLE);
    for (const name of ['panels', 'staff']) await chmod(join(manual, name), 0o755);
    expect(execFileSync(join(manual, 'staff'), ['executor', '--help'], { encoding: 'utf8' })).toBe(
      'Usage: staff executor --help\n',
    );
    const output = join(root, 'output');
    const built = await build('output');
    const manifest = JSON.parse(await readFile(join(output, 'runtime/mac-runtime.json'), 'utf8'));
    expect(manifest).toEqual({
      schema_version: 1,
      application_revision: options.revision,
      build_id: expect.stringMatching(/^[a-f0-9]{64}$/),
      architecture: 'arm64',
      platform: 'darwin',
    });
    const archived_schema: Buffer[] = [];
    const reader = new ArchiveMembers('extraction', (entry, member) => {
      if (member.path === 'server/executor/wire.schema.json')
        entry.on('data', (bytes: Buffer) => archived_schema.push(bytes));
    });
    reader.feed(gunzipSync(await readFile(join(output, 'panels-mac-runtime.tar.gz'))));
    reader.finish();
    const members = reader.members.map((entry) => entry.path);
    expect(members).toEqual(
      expect.arrayContaining([
        'bin/panels',
        'bin/staff',
        'launcher/Regular Staff Computer.app/Contents/Info.plist',
        'launcher/Regular Staff Computer.app/Contents/MacOS/Regular Staff Computer',
        'launcher/Regular Staff Messages Helper.app/Contents/MacOS/MessagesHelper',
        'node/bin/node',
        'server/node_modules/better-sqlite3/prebuilds/darwin-arm64.node',
        'server/executor/mac/entrypoint.ts',
        'server/executor/wire.schema.json',
        'server/node_modules/@anthropic-ai/claude-agent-sdk/package.json',
        ...given,
      ]),
    );
    expect(await readFile(join(output, 'runtime/server/executor/wire.schema.json'), 'utf8')).toBe(
      wire_schema,
    );
    expect(Buffer.concat(archived_schema).toString()).toBe(wire_schema);
    const relocated = join(root, 'relocated');
    await mkdir(relocated, { mode: 0o700 });
    const previous_umask = process.umask(0o077);
    try {
      await extract_publication_archive(join(output, 'panels-mac-runtime.tar.gz'), relocated);
      expect(process.umask()).toBe(0o077);
      expect(await digest_machine_build(relocated)).toBe(built.build_id);
    } finally {
      process.umask(previous_umask);
    }
    expect((await build('repeated')).build_id).toBe(built.build_id);
    // The account appears only in the files a join writes on the machine.
    const account = mac_installation_assets({
      home: '/Users/Owner & Test',
      revision: options.revision,
      executor_id: '00000000-0000-4000-8000-000000000000',
      server_url: 'https://127.0.0.1:9',
      backend_path: '/usr/bin:/bin',
    });
    expect(account.launch_agent).toContain('Owner &amp; Test');
    expect(account.launch_agent).toContain(
      '<key>KeepAlive</key><dict><key>SuccessfulExit</key><false/></dict><key>ThrottleInterval</key><integer>10</integer>',
    );
    expect(account.launch_agent).toContain('<key>ExitTimeOut</key><integer>90</integer>');
    expect(mac_launcher_bundle().launcher_source).not.toContain('/Users/');
    expect(mac_launcher_bundle().launcher_source).toContain('--panels-worker-spawn-v2');
    const changed_launcher = Buffer.from(native);
    changed_launcher[16] = 1;
    await put(join(launcher_app, 'Contents/MacOS/Regular Staff Computer'), changed_launcher);
    const changed = await build('changed-launcher');
    expect(changed.launcher_sha256).not.toBe(built.launcher_sha256);
    expect(changed.build_id).not.toBe(built.build_id);
    await put(join(node, 'bin/node'), Buffer.from('7f454c4600000000', 'hex'));
    await expect(build('refused')).rejects.toThrow('Darwin arm64 Mach-O');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

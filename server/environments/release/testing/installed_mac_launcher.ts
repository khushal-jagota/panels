import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { promisify } from 'node:util';
import { exchange_names } from '../../../core/locks/flock.ts';
import {
  MAC_RUNTIME_LAUNCHER_APP,
  mac_installation_paths,
} from '../../../executor/machine/platform.ts';
import { OUR_APP_IDS } from '../../../executor/machine/runtime/launcher_trial.ts';
import { INSTALLED_NAMES } from '../../../installation/names.ts';
import { mac_launcher_program } from '../../../installation/service_definition.ts';
import { digest_machine_build } from '../machine_identity.ts';

const execute = promisify(execFile);
// The first call of otool on a fresh Mac looks for the developer tools and can take a minute.
const run = (file: string, argv: string[]) => execute(file, argv, { timeout: 180_000 });
const developer_id = (app: string) =>
  run('/usr/bin/codesign', [
    '--verify',
    '--strict',
    '-R',
    '=anchor apple generic and certificate leaf[field.1.2.840.113635.100.6.1.13] exists',
    app,
  ]);

async function inspect(app: string) {
  await run('/usr/bin/codesign', ['--verify', '--strict', '-R', '=' + OUR_APP_IDS, app]);
  const { stderr } = await run('/usr/bin/codesign', ['-dv', '--verbose=4', app]);
  const binary = mac_launcher_program(app);
  // otool prints section contents without addresses or headers when run with -X.
  const { stdout } = await run('/usr/bin/otool', ['-X', '-s', '__TEXT', '__text', binary]);
  const bytes = stdout
    .split('\n')
    .filter((line) => /^\s*[\da-f]+(?:\s+[\da-f]+)*\s*$/i.test(line))
    .join('')
    .replace(/\s/g, '');
  assert.match(bytes, /^(?:[\da-f]{2}){16,}$/i);
  return {
    id: /^Identifier=(.+)$/m.exec(stderr)?.[1] ?? '',
    bundle_sha256: await digest_machine_build(app),
    code_sha256: createHash('sha256').update(Buffer.from(bytes, 'hex')).digest('hex'),
    info_sha256: createHash('sha256')
      .update(await readFile(join(app, 'Contents/Info.plist')))
      .digest('hex'),
    team: /^TeamIdentifier=(.+)$/m.exec(stderr)?.[1] ?? null,
    authority: /^Authority=(.+)$/m.exec(stderr)?.[1] ?? null,
    adhoc: /^Signature=adhoc$/m.test(stderr),
  };
}
type Signature = Awaited<ReturnType<typeof inspect>>;

/** The test signature in place of the real one. A program that runs goes on from its old file. */
export async function give_test_signature(app: string, original?: Signature): Promise<void> {
  original ??= await inspect(app);
  const temporary = await mkdtemp(join(dirname(app), '.qualification-'));
  try {
    const adapted = join(temporary, basename(app));
    await run('/usr/bin/ditto', [app, adapted]);
    await run('/usr/bin/codesign', [
      '--force',
      '--sign',
      '-',
      '--identifier',
      original.id,
      adapted,
    ]);
    const signature = await inspect(adapted);
    assert.equal(signature.adhoc, true);
    assert.equal(signature.code_sha256, original.code_sha256);
    assert.equal(signature.info_sha256, original.info_sha256);
    exchange_names(adapted, app);
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
}

export async function installed_mac_launcher(
  base: string,
  /** An update can give the app and the program folder new names. */
  installed: () => ReturnType<typeof mac_installation_paths>,
) {
  const paths = installed();
  assert.equal(process.platform, 'darwin');
  assert.equal(process.env.RUNNER_ENVIRONMENT, 'github-hosted');
  const runner_temp = process.env.RUNNER_TEMP!;
  assert.equal(base, join(runner_temp, basename(base)));
  assert.equal(dirname(await realpath(base)), await realpath(runner_temp));
  const mode = process.env.MAC_LAUNCHER_QUALIFICATION;
  assert.ok(mode === 'developer-id' || mode === 'ad-hoc');
  assert.equal(
    mode === 'developer-id',
    process.env.GITHUB_EVENT_NAME === 'push' && process.env.GITHUB_REF === 'refs/heads/main',
  );
  const inputs = JSON.parse(
    await readFile(join(base, 'evidence/qualification-inputs.json'), 'utf8'),
  );
  // After an update the program comes from the selected package.
  const package_root = await readFile(join(paths.state, 'updates/selection.json'), 'utf8').then(
    (text) => JSON.parse(text).runtime_path as string,
    () => paths.supervisor,
  );
  const original = await inspect(paths.app);
  assert.equal(
    original.bundle_sha256,
    await digest_machine_build(join(package_root, 'launcher', basename(paths.app))),
  );
  if (mode === 'developer-id' || inputs.mode === 'public predecessor release gate') {
    await developer_id(paths.app);
    assert.match(original.authority ?? '', /^Developer ID Application: /);
    assert.match(original.team ?? '', /^[A-Z0-9]{10}$/);
  }
  const evidence: {
    mode: string;
    predecessor: Signature;
    joined?: Signature;
    after_home_rollback?: Signature;
    candidate?: Signature;
  } = { mode, predecessor: original };
  const save = () =>
    writeFile(
      join(base, 'evidence/mac-launcher-signatures.json'),
      JSON.stringify(evidence, null, 2),
    );
  await save();
  if (mode === 'ad-hoc' && !original.adhoc) {
    await give_test_signature(paths.app, original);
  }
  const joined = await inspect(paths.app);
  evidence.joined = joined;
  await save();
  return {
    async verify_rollback() {
      evidence.after_home_rollback = await inspect(installed().app);
      assert.deepEqual(evidence.after_home_rollback, joined);
      await save();
    },
    async verify_current() {
      const paths = installed();
      let runtime = paths.supervisor;
      try {
        runtime = JSON.parse(
          await readFile(join(paths.state, 'updates/selection.json'), 'utf8'),
        ).runtime_path;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      }
      const manifest = JSON.parse(await readFile(join(runtime, 'mac-runtime.json'), 'utf8'));
      const publication = JSON.parse(await readFile(join(base, 'feed/publication.json'), 'utf8'));
      assert.equal(manifest.build_id, publication.parts.machines['darwin-arm64'].build_id);
      const candidate = await inspect(paths.app);
      evidence.candidate = candidate;
      await save();
      assert.equal(
        candidate.bundle_sha256,
        await digest_machine_build(join(runtime, MAC_RUNTIME_LAUNCHER_APP)),
      );
      assert.equal(candidate.id, INSTALLED_NAMES.mac_joined_machine_app_identifier.newest);
      if (mode === 'developer-id') {
        await developer_id(paths.app);
        assert.equal(joined.bundle_sha256, original.bundle_sha256);
        assert.match(candidate.authority ?? '', /^Developer ID Application: /);
        assert.equal(candidate.team, original.team);
      } else assert.equal(candidate.adhoc, true);
    },
  };
}

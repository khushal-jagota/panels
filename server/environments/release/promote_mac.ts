import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import {
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  readlink,
  rm,
  stat,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, relative, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { create as tar } from 'tar';
import { exchange_names } from '../../core/locks/flock.ts';
import { MAC_RUNTIME_ARCHIVE_NAME } from '../../executor/machine/configuration.ts';
import { MAC_RUNTIME_LAUNCHER_APP } from '../../executor/machine/platform.ts';
import {
  mac_designated_requirement,
  OUR_APP_IDS,
  stage_signed_launcher,
  with_newest_app_id,
} from '../../executor/machine/runtime/launcher_trial.ts';
import { INSTALLED_NAMES } from '../../installation/names.ts';
import { mac_launcher_program } from '../../installation/service_definition.ts';
import { WORKER_LAUNCHER_MODE } from '../../platform_runtime/darwin/launchd/configuration.ts';
import { hash_archive, write_hardlinks_as_files } from './archive.ts';
import { ARCHIVE_GZIP_LEVEL } from './configuration.ts';
import { app_tree_paths } from './identity.ts';
import { digest_machine_build } from './machine_identity.ts';
import type { MacRuntimePublication } from './mac_publication_contracts.ts';

const run = promisify(execFile);
const binary = mac_launcher_program(MAC_RUNTIME_LAUNCHER_APP);
const seal = MAC_RUNTIME_LAUNCHER_APP + '/Contents/_CodeSignature';
const helper = MAC_RUNTIME_LAUNCHER_APP + '/Contents/Helpers/Regular Staff Messages Helper.app';
const helperBinary = helper + '/Contents/MacOS/MessagesHelper';
const helperSeal = helper + '/Contents/_CodeSignature';
const marker = 'mac-runtime.json';
const receiptName = 'mac-runtime-publication.json';

const PAGE_BYTES = 0x4000;
// codesign reserves 18000 bytes by itself. One more page makes every program cross a page.
const TEST_SIGNATURE_BYTES = 18_000 + PAGE_BYTES;

/**
 * Reads a thin arm64 program. Signing appends the signature to the last segment, __LINKEDIT, so it
 * changes the two sizes of that segment and the size of the signature. `unsigned` holds every other
 * byte before the signature.
 */
function read_signed_program(program: Buffer) {
  assert.equal(program.readUInt32LE(0), 0xfeedfacf);
  assert.equal(program.readUInt32LE(4), 0x100000c);
  const commandsEnd = 32 + program.readUInt32LE(20);
  const linkedit: number[] = [],
    signature: number[] = [];
  let at = 32;
  for (let left = program.readUInt32LE(16); left > 0; left--) {
    const command = program.readUInt32LE(at),
      size = program.readUInt32LE(at + 4);
    assert.ok(size >= 8 && at + size <= commandsEnd);
    const segment = command === 0x19 && program.toString('latin1', at + 8, at + 24);
    if (segment && segment.replace(/\0+$/, '') === '__LINKEDIT') linkedit.push(at);
    if (command === 0x1d) signature.push(at);
    at += size;
  }
  assert.equal(at, commandsEnd);
  assert.deepEqual([linkedit.length, signature.length], [1, 1]);
  const segment = linkedit[0]!,
    command = signature[0]!;
  const signatureStart = program.readUInt32LE(command + 8);
  const segmentStart = Number(program.readBigUInt64LE(segment + 40));
  const memoryBytes = Number(program.readBigUInt64LE(segment + 32)),
    fileBytes = Number(program.readBigUInt64LE(segment + 48));
  assert.ok(commandsEnd <= segmentStart && segmentStart <= signatureStart);
  assert.equal(signatureStart + program.readUInt32LE(command + 12), program.length);
  assert.equal(segmentStart + fileBytes, program.length);
  const unsigned = Buffer.from(program.subarray(0, signatureStart));
  unsigned.fill(0, segment + 32, segment + 40);
  unsigned.fill(0, segment + 48, segment + 56);
  unsigned.fill(0, command + 12, command + 16);
  return { unsigned, memoryBytes, fileBytes };
}

export function compare_signed_programs(original: Buffer, signed: Buffer, name: string) {
  const before = read_signed_program(original),
    after = read_signed_program(signed);
  assert.ok(before.unsigned.equals(after.unsigned), name + ' changed outside its signature');
  // codesign adds pages for a larger signature and never takes them back.
  const pages = Math.ceil(after.fileBytes / PAGE_BYTES) * PAGE_BYTES;
  assert.equal(after.memoryBytes, Math.max(before.memoryBytes, pages), name);
}

async function entitlements(program: string) {
  const { stdout } = await run('/usr/bin/codesign', [
    '-d',
    '--entitlements',
    '-',
    '--xml',
    program,
  ]);
  return stdout;
}

export async function compareSignedPayload(
  original: string,
  signed: string,
  oldId: string,
  newId: string,
) {
  const names = async (root: string) =>
    (await app_tree_paths(root))
      .map((p) => relative(root, p))
      .filter((p) => ![seal, helperSeal].some((s) => p === s || p === s + '/CodeResources'));
  const before = await names(original);
  assert.deepEqual(await names(signed), before);
  for (const name of before) {
    const a = join(original, name),
      b = join(signed, name);
    const info = await lstat(a);
    assert.equal((await lstat(b)).mode, info.mode, name);
    if (info.isSymbolicLink()) assert.equal(await readlink(b), await readlink(a), name);
    else if (name === marker) {
      const raw = await readFile(a, 'utf8');
      const field = '"build_id":"' + oldId + '"';
      assert.equal(raw.split(field).length, 2);
      assert.equal(await readFile(b, 'utf8'), raw.replace(field, '"build_id":"' + newId + '"'));
    } else if (name === binary || name === helperBinary) {
      compare_signed_programs(await readFile(a), await readFile(b), name);
      assert.equal(await entitlements(b), await entitlements(a), name + ' entitlements');
    } else if (info.isFile()) assert.equal(await hash_archive(b), await hash_archive(a), name);
    else assert.ok(info.isDirectory(), name);
  }
}

async function promote(input: string, output: string, identity: string, previousApp: string) {
  assert.equal(process.platform, 'darwin');
  assert.notEqual(identity, '-', 'An ad hoc signature is too small to test the promotion');
  const production =
    process.env.GITHUB_REF === 'refs/heads/main' && process.env.GITHUB_EVENT_NAME === 'push';
  const signatureOptions = production
    ? ['--timestamp']
    : ['--signature-size', String(TEST_SIGNATURE_BYTES)];
  const source = join(input, MAC_RUNTIME_ARCHIVE_NAME);
  const qualified: MacRuntimePublication = JSON.parse(
    await readFile(join(input, receiptName), 'utf8'),
  );
  assert.equal(await hash_archive(source), qualified.archive_sha256);
  const work = await mkdtemp(join(tmpdir(), 'panels-launcher-sign-'));
  try {
    const original = join(work, 'qualified'),
      signed = join(work, 'signed'),
      final = join(work, 'final');
    for (const dir of [original, signed, final]) await mkdir(dir);
    const extract = (archive: string, dir: string) =>
      run('/usr/bin/tar', ['-xpf', archive, '-C', dir]);
    await extract(source, original);
    await extract(source, signed);
    assert.equal(await digest_machine_build(original), qualified.build_id);
    const app = join(signed, MAC_RUNTIME_LAUNCHER_APP);
    const verify = async (bundle: string, requirement: string) =>
      run('/usr/bin/codesign', ['--verify', '--strict', '-R', '=' + requirement, bundle]);
    const names = INSTALLED_NAMES.mac_joined_machine_app_identifier;
    const identifier = `identifier "${names.newest}"`;
    await verify(app, identifier);
    assert.equal(await digest_machine_build(app), qualified.launcher_sha256);
    const helperId = `identifier "${INSTALLED_NAMES.mac_messages_helper_identifier.newest}"`;
    await verify(join(signed, helper), helperId);
    await run('/usr/bin/codesign', [
      '--force',
      '--sign',
      identity,
      '--options',
      'runtime',
      ...signatureOptions,
      '--entitlements',
      resolve('server/executor/imessage/entitlements.plist'),
      join(signed, helper),
    ]);
    await run('/usr/bin/codesign', [
      '--force',
      '--sign',
      identity,
      '--options',
      'runtime',
      ...signatureOptions,
      app,
    ]);
    let notarization_id: string | null = null;
    let team: string | null = null;
    if (production) {
      const from_apple =
        ' and anchor apple generic and certificate leaf[field.1.2.840.113635.100.6.1.13] exists';
      await verify(previousApp, OUR_APP_IDS + from_apple);
      const old = await run('/usr/bin/codesign', ['-dv', '--verbose=4', '-r-', previousApp]);
      await verify(
        app,
        with_newest_app_id(mac_designated_requirement(old.stdout + '\n' + old.stderr)),
      );
      await verify(app, identifier + from_apple);
      team = /^TeamIdentifier=([A-Z0-9]{10})$/m.exec(old.stderr)?.[1] ?? null;
      assert.ok(team);
      await verify(
        join(signed, helper),
        helperId + ' and anchor apple generic and certificate leaf[subject.OU] = "' + team + '"',
      );
      const details = await run('/usr/bin/codesign', ['-dv', '--verbose=4', app]);
      assert.equal(/^TeamIdentifier=(.+)$/m.exec(details.stderr)?.[1], team);
      const zip = join(work, 'launcher.zip');
      await run('/usr/bin/ditto', ['-c', '-k', '--keepParent', app, zip]);
      const ticket = await run('/usr/bin/xcrun', [
        'notarytool',
        'submit',
        zip,
        '--key',
        process.env.NOTARY_KEY_PATH!,
        '--key-id',
        process.env.APPLE_NOTARY_API_KEY_ID!,
        '--issuer',
        process.env.APPLE_NOTARY_API_ISSUER_ID!,
        '--wait',
        '--output-format',
        'json',
      ]);
      const result = JSON.parse(ticket.stdout);
      assert.equal(result.status, 'Accepted');
      assert.match(result.id, /^[0-9a-f-]{36}$/i);
      notarization_id = result.id;
    } else {
      // Only a push to main can use a certificate from Apple. codesign exits 3 for another issuer.
      await assert.rejects(verify(app, 'anchor apple generic'), { code: 3 });
    }
    const newId = await digest_machine_build(signed);
    const rawMarker = await readFile(join(original, marker), 'utf8');
    assert.equal(JSON.parse(rawMarker).build_id, qualified.build_id);
    await writeFile(
      join(signed, marker),
      rawMarker.replace('"build_id":"' + qualified.build_id + '"', '"build_id":"' + newId + '"'),
    );
    await mkdir(output, { recursive: true });
    const archive = join(output, MAC_RUNTIME_ARCHIVE_NAME);
    await tar(
      {
        cwd: signed,
        file: archive,
        gzip: { level: ARCHIVE_GZIP_LEVEL },
        portable: true,
        onWriteEntry: write_hardlinks_as_files,
      },
      (await readdir(signed)).sort(),
    );
    await extract(archive, final);
    const finalApp = join(final, MAC_RUNTIME_LAUNCHER_APP);
    await verify(finalApp, identifier);
    await verify(join(final, helper), helperId);
    await compareSignedPayload(original, final, qualified.build_id, newId);
    assert.equal(await digest_machine_build(final), newId);
    const launcherHash = await digest_machine_build(finalApp);
    assert.equal(launcherHash, await digest_machine_build(app));
    const installed = join(work, 'installed.app');
    const staged = join(work, 'staged.app');
    await run('/usr/bin/ditto', [previousApp, installed]);
    const { stderr: before } = await run('/usr/bin/codesign', ['-dv', previousApp]);
    const renamed = /^Identifier=(.+)$/m.exec(before)?.[1] !== names.newest;
    assert.equal(await stage_signed_launcher(finalApp, staged, installed), renamed);
    exchange_names(installed, staged);
    assert.equal(await digest_machine_build(installed), launcherHash);
    const probe = await run(
      mac_launcher_program(installed),
      [WORKER_LAUNCHER_MODE, join(final, 'node/bin/node'), '-p', '"panels-worker-ready"'],
      { timeout: 30_000 },
    );
    assert.equal(probe.stdout.trim(), 'panels-worker-ready');
    const archiveHash = await hash_archive(archive);
    await writeFile(
      join(output, receiptName),
      JSON.stringify({
        ...qualified,
        archive_sha256: archiveHash,
        archive_size: (await stat(archive)).size,
        build_id: newId,
        repeat_build_id: undefined,
        launcher_sha256: launcherHash,
      }) + '\n',
    );
    await writeFile(
      join(output, 'signing-proof.json'),
      JSON.stringify({
        qualified_build_id: qualified.build_id,
        qualified_archive_sha256: qualified.archive_sha256,
        signed_build_id: newId,
        signed_archive_sha256: archiveHash,
        qualified_launcher_sha256: qualified.launcher_sha256,
        signed_launcher_sha256: launcherHash,
        team,
        notarization_id,
      }) + '\n',
    );
  } finally {
    await rm(work, { recursive: true, force: true });
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [input, output, identity, previous] = process.argv.slice(2);
  assert.ok(
    input && output && identity && previous,
    'Expected qualified directory, signed directory, signing identity and previous launcher path',
  );
  await promote(resolve(input), resolve(output), identity, resolve(previous));
}

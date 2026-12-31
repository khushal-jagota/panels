import { signingKey, checkFiles, publish } from './linux-release.mjs';
import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const folder = fileURLToPath(new URL('.', import.meta.url));

export async function checkLinuxUpdates(build) {
  const load = createRequire(import.meta.url);
  const { verifyLinuxUpdate: verify, linuxOffer } = load(join(build, 'linux_signature.js'));
  const { saveLinuxArchive, unpackLinuxArchive } = load(join(build, 'linux_archive.js'));
  const keys = Array.from({ length: 3 }, () => generateKeyPairSync('ed25519'));
  const published = keys.slice(0, 2).map(pair => pair.publicKey.export({ type: 'spki', format: 'der' }).toString('base64'));
  const shipping = JSON.parse(readFileSync(join(folder, '../desktop/src/updates/linux_public_keys.json')));
  const archive = process.platform === 'linux' ? execFileSync('tar', ['-czf', '-', './linux-key-checks.mjs'], { cwd: folder }) : Buffer.from('archive');
  const hash = createHash('sha512').update(archive).digest('base64');
  const name = 'regular-staff.tar.gz';
  const list = version => Buffer.from(`version: ${version}\npath: ${name}\nsha512: ${hash}\n`);
  const first = list('1.0.10');
  const next = list('1.1.0');
  const directory = mkdtempSync(join(tmpdir(), 'linux-signature-'));
  try {
    const file = join(directory, 'latest-linux.yml');
    writeFileSync(file, first);
    const missing = spawnSync(process.execPath, [join(folder, 'sign-linux-update.mjs'), file], { input: '' });
    assert.notEqual(missing.status, 0);
    assert.equal(missing.stdout.length, 0);
    const signature = execFileSync(process.execPath, [join(folder, 'sign-linux-update.mjs'), file], {
      input: keys[0].privateKey.export({ format: 'der', type: 'pkcs8' }).toString('base64'),
    });
    const signed = bytes => sign(null, bytes, keys[0].privateKey);
    const check = (bytes, sig = signed(bytes)) => verify(published, '1.0.9', bytes, sig);
    assert.equal(check(first, signature).sha512, hash);
    assert.throws(() => verify(published, '1.0.9', first, signature, '1.0.11'), /Invalid Linux update list/);
    assert.throws(() => signingKey([]));
    const key = signingKey(published);
    writeFileSync(join(directory, name), archive);
    for (const suffix of ['deb', 'rpm']) writeFileSync(join(directory, 'Regular-Staff.' + suffix), suffix);
    assert.throws(() => checkFiles(directory, '1.0.10', key), /ENOENT/);
    writeFileSync(file + '.sig', sign(null, first, keys[1].privateKey));
    assert.throws(() => checkFiles(directory, '1.0.10', key), /do not match/);
    writeFileSync(file + '.sig', signature);
    assert.throws(() => checkFiles(directory, '1.0.11', key), /do not match/);
    checkFiles(directory, '1.0.10', key);
    await checkDraft(directory);
    rmSync(join(directory, name));
    assert.equal(verify(published, '1.0.10', next, sign(null, next, keys[1].privateKey)).version, '1.1.0');
    if (shipping.length) signingKey(shipping);
    for (const trusted of [[], [published[0], published[0]]])
      assert.throws(() => verify(trusted, '1.0.9', first, signature), /signature/);
    assert.throws(() => verify(published, '1.0.9', first, undefined), /signature/);
    assert.throws(() => check(first, sign(null, first, keys[2].privateKey)), /signature/);
    assert.throws(() => check(next, signature), /signature/);
    for (const current of ['1.0.10', '1.0.11']) assert.equal(verify(published, current, first, signature), null);
    for (const bad of [Buffer.concat([first, next]), Buffer.from(first.toString().replace(name, 'other.tar.gz')),
      Buffer.from(first + 'minimumPackage: 01.0.0\n'), Buffer.from(first + 'extra: field\n')])
      assert.throws(() => check(bad), /Invalid Linux update list/);

    const listWithFloor = Buffer.from(first + 'minimumPackage: 1.0.5\n');
    const request = async url => new Response(url.pathname.endsWith('.sig') ? signed(listWithFloor) : listWithFloor);
    const offer = installed => linuxOffer('https://example.invalid/', '1.0.9', installed, request, AbortSignal.timeout(1000));
    writeFileSync(join(build, 'linux_public_keys.json'), JSON.stringify(published));
    assert.equal((await offer('1.0.4')).kind, 'package');
    const available = await offer('1.0.5');
    assert.equal(available.url.pathname, '/' + name);
    const filePath = join(directory, name);
    await assert.rejects(saveLinuxArchive(new Response('changed'), filePath, available.sha512), /does not match/);
    await assert.rejects(linuxOffer('https://example.invalid/', '1.0.9', '1.0.5',
      async url => new Response(url.pathname.endsWith('.sig') ? signed(listWithFloor) : Buffer.alloc(4097)),
      AbortSignal.timeout(1000)), /too large/);
    await saveLinuxArchive(new Response(archive), filePath, available.sha512);
    if (process.platform !== 'linux') return;
    const target = join(directory, 'app');
    await unpackLinuxArchive(filePath, hash, target);
    assert.deepEqual(readFileSync(join(target, 'linux-key-checks.mjs')), readFileSync(join(folder, 'linux-key-checks.mjs')));
    rmSync(filePath);
    writeFileSync(filePath, 'changed after download');
    await assert.rejects(unpackLinuxArchive(filePath, hash, join(directory, 'changed')), /does not match/);
    const corrupt = Buffer.alloc(2 * 1024 * 1024);
    writeFileSync(filePath, corrupt);
    await assert.rejects(unpackLinuxArchive(filePath, createHash('sha512').update(corrupt).digest('base64'),
      join(directory, 'corrupt')), { failure: 'verify' });
    symlinkSync('../outside', join(directory, 'link'));
    const link = execFileSync('tar', ['-czf', '-', './link'], { cwd: directory });
    writeFileSync(filePath, link);
    await assert.rejects(unpackLinuxArchive(filePath, createHash('sha512').update(link).digest('base64'),
      join(directory, 'linked')), /Unexpected path/);
    for (const path of ['../outside', '/outside', './nested/../../outside']) {
      const bad = execFileSync('tar', ['-czf', '-', '--transform=s|.*|' + path + '|', './linux-key-checks.mjs'], { cwd: folder });
      writeFileSync(filePath, bad);
      await assert.rejects(unpackLinuxArchive(filePath, createHash('sha512').update(bad).digest('base64'),
        join(directory, 'bad')), /Unexpected path/);
    }
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

async function checkDraft(directory) {
  for (const damaged of [true, false]) {
    const uploads = new Map();
    const downloads = [];
    let latest = 'desktop-v0.0.11433';
    let visible = false;
    const run = publish(directory, '1.0.10', 'commit', async (url, { method, body }) => {
      assert.equal(visible, false);
      if (url.endsWith('/releases')) {
        const draft = JSON.parse(body);
        assert.equal(draft.tag_name, 'linux-v1.0.10');
        assert.equal(draft.target_commitish, 'commit');
        assert.equal(draft.draft, true);
        return Response.json({ id: 8, draft: true });
      }
      if (method === 'POST') {
        const name = new URL(url).searchParams.get('name');
        const id = uploads.size + 1;
        uploads.set(id, { name, body });
        return Response.json({ id, name });
      }
      if (method === 'PATCH') {
        assert.ok(url.endsWith('/releases/8'));
        assert.deepEqual(downloads.sort(), ['Regular-Staff.deb', 'Regular-Staff.rpm', 'latest-linux.yml',
          'latest-linux.yml.sig', 'regular-staff.tar.gz']);
        const change = JSON.parse(body);
        if (change.make_latest !== 'false') latest = 'linux-v1.0.10';
        visible = !change.draft;
        return Response.json({ ...change, tag_name: 'linux-v1.0.10' });
      }
      const asset = uploads.get(Number(url.split('/').pop()));
      downloads.push(asset.name);
      return new Response(damaged && downloads.length === 5 ? 'damaged' : asset.body);
    });
    if (damaged) await assert.rejects(run, /Draft differs/);
    else await run;
    assert.equal(visible, !damaged);
    assert.equal(latest, 'desktop-v0.0.11433');
  }
}

import { checkFiles, publish } from './linux-release.mjs';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const folder = fileURLToPath(new URL('.', import.meta.url));

export async function checkLinuxUpdates(build) {
  const load = createRequire(import.meta.url);
  const { readLinuxUpdate, linuxOffer } = load(join(build, 'linux_list.js'));
  const { saveLinuxArchive, unpackLinuxArchive } = load(join(build, 'linux_archive.js'));
  const archive = process.platform === 'linux' ? execFileSync('tar', ['-czf', '-', './linux-release-checks.mjs'], { cwd: folder }) : Buffer.from('archive');
  const hash = createHash('sha512').update(archive).digest('base64');
  const name = 'regular-staff.tar.gz';
  const list = version => Buffer.from(`version: ${version}\npath: ${name}\nsha512: ${hash}\n`);
  const first = list('1.0.10');
  const directory = mkdtempSync(join(tmpdir(), 'linux-release-'));
  try {
    assert.equal(readLinuxUpdate('1.0.9', first, '1.0.10').sha512, hash);
    for (const release of ['1.0.9', '1.0.11'])
      assert.throws(() => readLinuxUpdate('1.0.9', first, release), /Invalid Linux update list/);
    for (const current of ['1.0.10', '1.0.11']) assert.equal(readLinuxUpdate(current, first, '1.0.10'), null);
    for (const bad of [Buffer.concat([first, list('1.1.0')]), Buffer.from(first.toString().replace(name, 'other.tar.gz')),
      Buffer.from(first + 'minimumPackage: 01.0.0\n'), Buffer.from(first + 'extra: field\n')])
      assert.throws(() => readLinuxUpdate('1.0.9', bad), /Invalid Linux update list/);

    writeFileSync(join(directory, 'latest-linux.yml'), first);
    writeFileSync(join(directory, name), archive);
    for (const suffix of ['deb', 'rpm']) writeFileSync(join(directory, 'Regular-Staff.' + suffix), suffix);
    checkFiles(directory, '1.0.10');
    assert.throws(() => checkFiles(directory, '1.0.11'), /do not match/);
    await checkDraft(directory);
    writeFileSync(join(directory, name), 'changed');
    assert.throws(() => checkFiles(directory, '1.0.10'), /do not match/);
    rmSync(join(directory, name));

    const listWithFloor = Buffer.from(first + 'minimumPackage: 1.0.5\n');
    const offer = (installed, body = listWithFloor) => linuxOffer('https://example.invalid/', '1.0.9', installed,
      async () => new Response(body), AbortSignal.timeout(1000), '1.0.10');
    assert.equal((await offer('1.0.4')).kind, 'package');
    const available = await offer('1.0.5');
    assert.equal(available.url.pathname, '/' + name);
    const filePath = join(directory, name);
    await assert.rejects(saveLinuxArchive(new Response('changed'), filePath, available.sha512), /does not match/);
    await assert.rejects(offer('1.0.5', Buffer.alloc(4097)), /too large/);
    await saveLinuxArchive(new Response(archive), filePath, available.sha512);
    if (process.platform !== 'linux') return;
    const target = join(directory, 'app');
    await unpackLinuxArchive(filePath, hash, target);
    assert.deepEqual(readFileSync(join(target, 'linux-release-checks.mjs')), readFileSync(join(folder, 'linux-release-checks.mjs')));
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
      const bad = execFileSync('tar', ['-czf', '-', '--transform=s|.*|' + path + '|', './linux-release-checks.mjs'], { cwd: folder });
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
          'regular-staff.tar.gz']);
        const change = JSON.parse(body);
        if (change.make_latest !== 'false') latest = 'linux-v1.0.10';
        visible = !change.draft;
        return Response.json({ ...change, tag_name: 'linux-v1.0.10' });
      }
      const asset = uploads.get(Number(url.split('/').pop()));
      downloads.push(asset.name);
      return new Response(damaged && downloads.length === 4 ? 'damaged' : asset.body);
    });
    if (damaged) await assert.rejects(run, /Draft differs/);
    else await run;
    assert.equal(visible, !damaged);
    assert.equal(latest, 'desktop-v0.0.11433');
  }
}

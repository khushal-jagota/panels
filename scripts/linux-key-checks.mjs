import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const folder = fileURLToPath(new URL('.', import.meta.url));

export function checkLinuxUpdates(verify) {
  const keys = Array.from({ length: 3 }, () => generateKeyPairSync('ed25519'));
  const published = keys.slice(0, 2).map(pair => pair.publicKey.export({ type: 'spki', format: 'der' }).toString('base64'));
  const empty = JSON.parse(readFileSync(join(folder, '../desktop/src/updates/linux_public_keys.json')));
  const archive = Buffer.from('archive');
  const hash = createHash('sha512').update(archive).digest('base64');
  const name = 'regular-staff.tar.gz';
  const list = version => Buffer.from(`version: ${version}\npath: ${name}\nsha512: ${hash}\n`);
  const first = list('1.0.10');
  const next = list('1.1.0');
  const directory = mkdtempSync(join(tmpdir(), 'linux-signature-'));
  try {
    const file = join(directory, 'latest-linux.yml');
    writeFileSync(file, first);
    const signature = execFileSync(process.execPath, [join(folder, 'sign-linux-update.mjs'), file], {
      input: keys[0].privateKey.export({ format: 'der', type: 'pkcs8' }).toString('base64'),
    });
    const check = (trusted, version, bytes, sig, data = archive) => verify(trusted, version, name, bytes, sig, data);
    assert.equal(check(published, '1.0.9', first, signature), true);
    assert.equal(check(published, '1.0.10', next, sign(null, next, keys[1].privateKey)), true);
    assert.equal(check(empty, '1.0.9', first, signature), false);
    assert.equal(check([], '1.0.9', first, signature), false);
    assert.equal(check(published, '1.0.9', first, undefined), false);
    assert.equal(check(published, '1.0.9', first, sign(null, first, keys[2].privateKey)), false);
    assert.equal(check(published, '1.0.9', next, signature), false);
    assert.equal(check(published, '1.0.10', first, signature), false);
    assert.equal(check(published, '1.0.11', first, signature), false);
    assert.equal(check(published, '1.0.9', first, signature, Buffer.from('changed')), false);
    const duplicate = Buffer.concat([first, next]);
    assert.equal(check(published, '1.0.9', duplicate, sign(null, duplicate, keys[0].privateKey)), false);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

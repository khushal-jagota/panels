import { createHash, createPublicKey, verify } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const files = ['Regular-Staff.deb', 'Regular-Staff.rpm', 'regular-staff.tar.gz', 'latest-linux.yml', 'latest-linux.yml.sig'];
const activeKey = 0;

export function signingKey(keys) {
  if (!Array.isArray(keys) || keys.length !== 2 || keys[0] === keys[1]) throw Error('Expected two Linux update keys');
  return keys.map(value => {
    const key = createPublicKey({ key: Buffer.from(value, 'base64'), format: 'der', type: 'spki' });
    if (key.asymmetricKeyType !== 'ed25519' || key.export({ format: 'der', type: 'spki' }).toString('base64') !== value)
      throw Error('Invalid Linux update key');
    return key;
  })[activeKey];
}

export function checkFiles(directory, version, key) {
  const read = name => readFileSync(join(directory, name));
  const digest = createHash('sha512').update(read('regular-staff.tar.gz')).digest('base64');
  const list = read('latest-linux.yml');
  const expected = 'version: ' + version + '\npath: regular-staff.tar.gz\nsha512: ' + digest + '\n';
  const extra = list.subarray(Buffer.byteLength(expected)).toString();
  if (!list.subarray(0, Buffer.byteLength(expected)).equals(Buffer.from(expected)) ||
      (extra && !/^minimumPackage: (?:0|[1-9]\d*)(?:\.(?:0|[1-9]\d*)){2}\n$/.test(extra)) ||
      !verify(null, list, key, read('latest-linux.yml.sig')))
    throw Error('Linux release files do not match the signing key, version or archive');
}

export async function publish(directory, version, sha, request) {
  const base = 'https://api.github.com/repos/regularstaff/regular-staff/releases';
  const tag = 'linux-v' + version;
  const draft = await (await request(base, {
    method: 'POST', body: JSON.stringify({
      tag_name: tag, target_commitish: sha, name: 'Regular Staff for Linux ' + version,
      draft: true, make_latest: 'false',
    }),
  })).json();
  if (!draft.draft || !Number.isSafeInteger(draft.id)) throw Error('Expected a Linux release draft');
  for (const name of files) {
    const bytes = readFileSync(join(directory, name));
    if (!bytes.length) throw Error('Empty Linux file: ' + name);
    const upload = 'https://uploads.github.com/repos/regularstaff/regular-staff/releases/' + draft.id + '/assets?name=' + name;
    const asset = await (await request(upload, {
      method: 'POST', headers: { 'Content-Type': 'application/octet-stream' }, body: bytes,
    })).json();
    if (asset.name !== name || !Number.isSafeInteger(asset.id)) throw Error('Unexpected Linux asset');
    const download = await request(base + '/assets/' + asset.id, { headers: { Accept: 'application/octet-stream' } });
    if (!bytes.equals(Buffer.from(await download.arrayBuffer()))) throw Error('Draft differs: ' + name);
  }
  const published = await (await request(base + '/' + draft.id, {
    method: 'PATCH', body: JSON.stringify({ draft: false, make_latest: 'false' }),
  })).json();
  if (published.draft !== false || published.tag_name !== tag) throw Error('Linux release was not published');
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const key = signingKey(JSON.parse(readFileSync('desktop/src/updates/linux_public_keys.json')));
  const version = '0.0.' + Number(process.env.GITHUB_RUN_NUMBER) * 3;
  const command = process.argv[2];
  if (command !== 'keys') checkFiles('packages', version, key);
  if (command === 'publish') {
    await publish('packages', version, process.env.GITHUB_SHA, async (url, options) => {
      const response = await fetch(url, {
        ...options,
        headers: {
          Authorization: 'Bearer ' + process.env.GITHUB_TOKEN,
          'Content-Type': 'application/json',
          ...options.headers,
        },
      });
      if (!response.ok) throw Error('GitHub Linux release request failed: ' + response.status);
      return response;
    });
  }
}

// The app installs whatever release these checks accept. The cases are fictional, and the server
// and scripts/regular_staff_install.py answer the same ones in their own tests. No network.
const assert = require('node:assert/strict');
const { test } = require('node:test');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');

const { releaseAssetNumber, findRelease, releaseAtFixedAddress } = require(join(process.env.REGULAR_STAFF_DESKTOP_TEST_BUILD, 'this_computer/release.js'));
const { homeRoot, installFolderPathTooLong } = require(join(process.env.REGULAR_STAFF_DESKTOP_TEST_BUILD, 'this_computer/mac.js'));

const shared = JSON.parse(readFileSync(join(__dirname, '../../../server/environments/release/testing/published_releases.json'), 'utf8'));
const isObject = (value) => typeof value === 'object' && value !== null && !Array.isArray(value);
const changed = (base, change) => !isObject(base) || !isObject(change) ? change
  : { ...base, ...Object.fromEntries(Object.entries(change).map(([key, value]) => [key, changed(base[key], value)])) };

function built({ number, published_at, release = {}, publication = {} }) {
  const [base, proof] = JSON.parse(JSON.stringify([shared.release, shared.publication])
    .replaceAll('@sha', String(number).repeat(40)).replaceAll('@run', `${number}9`)
    .replace(/"@n(\d)"/g, `${number}$1`).replace(/@n(\d)/g, `${number}$1`));
  return { release: changed({ ...base, published_at }, release), publication: changed(proof, publication) };
}

test('the app answers each shared release and redirect case', async () => {
  for (const { url, result } of shared.asset_redirects) {
    const verify = () => releaseAssetNumber(new URL(url));
    if (result === 'refused') assert.throws(verify, /another repository/);
    else assert.equal(verify(), result === 'verified');
  }
  for (const item of shared.cases) {
    const releases = item.releases.map(built);
    const listed = [...Array(item.padding ?? 0).fill({ tag_name: 'desktop-v1.0.0' }), ...releases.map(({ release }) => release)];
    const read = async (path) => {
      const page = /^releases\?per_page=100&page=(\d+)$/.exec(path);
      if (page) return listed.slice((page[1] - 1) * 100, page[1] * 100);
      return releases[item.releases.findIndex(({ number }) => path === `releases/assets/${number}0`)].publication;
    };
    for (const [name, wanted] of [['linux_home', 'linux_home'], ['linux_executor', 'linux_executor'], ['darwin_home', 'mac_home'], ['darwin_executor', 'mac']]) {
      if (!(name in item.answers)) continue;
      const answer = await findRelease(read, wanted, item.revision)
        .then((found) => found.assetId, (error) => error.message.includes('failed its safety check') ? 'refused' : 'none');
      assert.equal(answer, item.answers[name], `${item.name}: ${name}`);
    }
  }

  // GitHub lists only the first 1,000 releases and answers page 11 with an error.
  const { release, publication } = built({ number: 1, published_at: '2031-01-01T00:00:00Z' });
  for (const place of [0, 999]) {
    const listed = Array(1100).fill({ tag_name: 'desktop-v1.0.0' });
    listed[place] = release;
    const found = await findRelease(async (path) => {
      const page = Number(/&page=(\d+)$/.exec(path)?.[1] ?? 0);
      if (page > 10) throw new Error('GitHub answered with status 422.');
      return page ? listed.slice((page - 1) * 100, page * 100) : publication;
    }, 'linux_home');
    assert.equal(found.assetId, 11, `place ${place}`);
  }
});

test('the app answers each shared case at the fixed address', () => {
  for (const item of shared.fixed_address_cases) {
    const file = isObject(item.file) ? JSON.stringify(built(item.file).publication) : item.file;
    for (const [name, wanted] of [['linux_home', 'linux_home'], ['linux_executor', 'linux_executor'], ['darwin_home', 'mac_home'], ['darwin_executor', 'mac']]) {
      let answer;
      try { answer = releaseAtFixedAddress(file, wanted, item.revision)?.assetId ?? 'list'; } catch (error) {
        assert.match(error.message, /failed its safety check/);
        answer = 'refused';
      }
      assert.equal(answer, item.answers[name], `${item.name}: ${name}`);
    }
  }
});

// A folder whose socket path passes 103 bytes failed only after a ten-minute install. It must refuse first.
test('an install folder too long for the server socket refuses before the download', () => {
  for (const length of [24, 25, 26, 27]) {
    const home = '/Users/' + 'a'.repeat(length);
    const root = homeRoot(home);
    assert.equal(root, join(home, 'Library/Application Support', length === 24 ? 'RegularStaff' : 'PanelsHome'));
    assert.equal(installFolderPathTooLong(root) !== null, length === 27);
  }
  const fits = '/Users/' + 'a'.repeat(26) + '/Library/Application Support/PanelsHome';
  assert.equal(Buffer.byteLength(fits + '/data/executor-link/server.sock'), 103);
  assert.equal(installFolderPathTooLong(fits), null);
  assert.match(installFolderPathTooLong(fits.replace('/Users/', '/Users/b')), /too long for macOS/);
});

// The app installs whatever release these checks accept, so they must refuse anything that is
// not a trusted Mac home publication. Fictional releases only; no network.
const assert = require('node:assert/strict');
const { test } = require('node:test');
const { join } = require('node:path');

const { findMacHomeRelease, trustedMacHomeRelease } = require(join(process.env.PANELS_DESKTOP_TEST_BUILD, 'this_mac/release.js'));
const { installFolderPathTooLong } = require(join(process.env.PANELS_DESKTOP_TEST_BUILD, 'this_mac/setup.js'));

const sha = 'a'.repeat(40);
const digest = 'b'.repeat(64);
const workflow = '.github/workflows/publish-typescript-release.yml';

function release(change = {}) {
  return {
    tag_name: `server-${sha}-123-1`,
    target_commitish: sha,
    draft: false,
    prerelease: false,
    assets: [{ id: 7, name: 'publication.json' }, { id: 42, name: 'mac-home.zip', size: 800 }, { id: 43, name: 'app.zip' }],
    ...change,
  };
}

function publication(change = {}, home = {}, contract = {}) {
  return {
    source_run: {
      repository: 'khushal-jagota/panels', event: 'push', ref: 'refs/heads/main',
      workflow_path: workflow, workflow_ref: `khushal-jagota/panels/${workflow}@refs/heads/main`,
      source_sha: sha, run_id: '123', run_attempt: '1',
    },
    publication_run_id: 123,
    artifact_source: 'github-release',
    expires_at: null,
    mac_home: {
      artifact_source: 'github-release', artifact_id: 42, archive_sha256: digest,
      manifest: { app_sha: sha, runtime_contract: { system: 'darwin', architecture: 'arm64', version: 2, role: 'home', ...contract } },
      ...home,
    },
    ...change,
  };
}

test('a trusted publication names its Mac home archive', () => {
  assert.deepEqual(trustedMacHomeRelease(release(), publication()), { assetId: 42, size: 800, archiveSha256: digest, revision: sha });
});

test('each identity or target mismatch refuses', () => {
  const run = publication().source_run;
  const refused = [
    [release(), publication({ source_run: { ...run, workflow_ref: `someone/fork/${workflow}@refs/heads/main` } })],
    [release(), publication({ source_run: { ...run, repository: 'someone/fork', workflow_ref: `someone/fork/${workflow}@refs/heads/main` } })],
    [release(), publication({ source_run: { ...run, ref: 'refs/heads/staging' } })],
    [release({ tag_name: `server-${sha}-124-1` }), publication()],
    [release({ target_commitish: 'c'.repeat(40) }), publication()],
    [release(), publication({ expires_at: '2027-01-01T00:00:00Z' })],
    [release(), publication({}, { artifact_id: 43 })],
    [release(), publication({}, { archive_sha256: 'not-a-digest' })],
    [release(), publication({}, {}, { system: 'linux', architecture: 'x86_64' })],
    [release(), publication({}, {}, { role: 'executor' })],
  ];
  for (const [candidate, published] of refused) assert.throws(() => trustedMacHomeRelease(candidate, published));
});

test('the most recently published server release is the one checked, whatever the list order', async () => {
  const reads = [];
  const older = release({ published_at: '2026-12-21T02:41:09Z', assets: [{ id: 6, name: 'publication.json' }] });
  const found = await findMacHomeRelease(async (path) => {
    reads.push(path);
    if (path.startsWith('releases?')) return [
      older,
      release({ tag_name: 'desktop-v1', published_at: '2026-12-22T00:00:00Z', assets: [{ id: 1, name: 'publication.json' }] }),
      release({ draft: true, published_at: '2026-12-22T00:00:00Z' }),
      release({ published_at: '2026-12-21T07:55:48Z' }),
    ];
    return publication();
  });
  assert.equal(found.assetId, 42);
  assert.deepEqual(reads, ['releases?per_page=100&page=1', 'releases/assets/7']);
});

// A folder whose socket path passes 103 bytes failed only after a ten-minute install. It must refuse first.
test('an install folder too long for the server socket refuses before the download', () => {
  const fits = '/Users/' + 'a'.repeat(26) + '/Library/Application Support/PanelsHome';
  assert.equal(Buffer.byteLength(fits + '/data/executor-link/server.sock'), 103);
  assert.equal(installFolderPathTooLong(fits), null);
  assert.match(installFolderPathTooLong(fits.replace('/Users/', '/Users/b')), /too long for macOS/);
});

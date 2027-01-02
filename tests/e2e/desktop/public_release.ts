import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const between = '0.0.11466';
const repository = 'regularstaff/regular-staff';
type Log = (line: string) => void;

function verifyHash(file: string, expected: string, log: Log) {
  const digest = createHash('sha256').update(readFileSync(file)).digest('hex');
  log(`${file} SHA-256 ${digest}`);
  assert.equal(digest, expected);
}

export function signature(bundle: string, log: Log, old = false) {
  execFileSync('/usr/bin/codesign', ['--verify', '--deep', '--strict', bundle]);
  const result = spawnSync('/usr/bin/codesign', ['-dv', '--verbose=4', bundle], { encoding: 'utf8' });
  assert.equal(result.status, 0);
  log(result.stderr);
  assert.match(result.stderr, /^TeamIdentifier=FB99BBDJBA$/m);
  assert.equal(result.stderr.match(/^Identifier=(.*)$/m)?.[1], old ? 'com.khushaljagota.panels.desktop' : 'com.regularstaff.desktop');
  const hash = result.stderr.match(/^CDHash=(.+)$/m)?.[1];
  assert(hash);
  return hash;
}

export async function published(target: string, builds: string, log: Log) {
  assert.match(target, /^0\.0\.[1-9]\d*$/);
  const rehearsal = target === between;
  assert(rehearsal || Number(target.split('.')[2]) > 11466);
  const version = rehearsal ? '0.0.11442' : between;
  const prefix = rehearsal ? 'desktop-v' : 'mac-v';
  const name = rehearsal ? 'Panels-mac-arm64.zip' : 'Regular-Staff-arm64.zip';
  const firstHash = rehearsal ? 'c2c53e2808c288c0bffd3a663bf3f3d55864a6f69702851e6f8e99f501814760'
    : '1beffc210fec172a044a16ef282cbd7592fd57a36ea8286a2d09b330d3933403';
  const firstCommit = rehearsal ? '610afae0be191257b2a5e57fff727f0aa4671db1' : 'bfcb3779865b55c847a0ceba08e09a75adba2e88';
  async function asset(number: string) {
    const tag = prefix + number;
    const api = `https://api.github.com/repos/${repository}`;
    const [release, ref] = await Promise.all(['releases/tags/', 'git/ref/tags/'].map(async path => {
      const response = await fetch(api + '/' + path + tag);
      assert(response.ok, `${tag} ${path} HTTP ${response.status}`);
      return response.json();
    }));
    assert.equal(release.tag_name, tag);
    assert(!release.draft && !release.prerelease);
    assert.equal(ref.object.type, 'commit');
    assert.equal(release.target_commitish, ref.object.sha);
    const zip = release.assets.find((item: { name: string }) => item.name === name);
    assert.match(zip.digest, /^sha256:[0-9a-f]{64}$/);
    log(`${tag} source ${ref.object.sha} ${name} ${zip.digest}`);
    return { commit: ref.object.sha, hash: zip.digest.slice(7), url: zip.browser_download_url };
  }
  const [start, end] = await Promise.all([asset(version), asset(target)]);
  assert.equal(start.commit, firstCommit);
  assert.equal(start.hash, firstHash);
  mkdirSync(builds, { recursive: true });
  const archive = join(builds, name);
  execFileSync('/usr/bin/curl', ['-fsSL', '--retry', '3', '-o', archive, start.url]);
  verifyHash(archive, firstHash, log);
  return {
    rehearsal, first: { archive, version },
    checkOffer(data: string) {
      const folders = readdirSync(data).filter(name => name.startsWith('desktop-update-'));
      assert.equal(folders.length, 1);
      const downloaded = join(data, folders[0]!, 'update.zip');
      verifyHash(downloaded, end.hash, log);
      const copy = join(builds, 'offered');
      execFileSync('/usr/bin/ditto', ['-x', '-k', downloaded, copy]);
      const app = rehearsal ? join(copy, 'Panels.app/Contents/Helpers/Regular Staff.app') : join(copy, 'Regular Staff.app');
      return signature(app, log);
    },
  };
}

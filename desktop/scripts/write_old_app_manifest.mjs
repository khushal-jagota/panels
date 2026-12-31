// Pack the stapled package under the old app ID, and write the list that installed apps read.
// Usage: node write_old_app_manifest.mjs FOLDER NEW_MANIFEST
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
const { load, dump } = createRequire(import.meta.url)('js-yaml');
const [folder, newManifest] = process.argv.slice(2);
const { version, releaseDate } = load(readFileSync(newManifest, 'utf8'));
const url = 'Panels-mac-arm64.zip';
const archive = join(folder, url);
execFileSync('/usr/bin/ditto', ['-c', '-k', '--keepParent', join(folder, 'Panels.app'), archive]);
const file = readFileSync(archive);
const sha512 = createHash('sha512').update(file).digest('base64');
writeFileSync(join(folder, 'latest-mac.yml'), dump({
  version, files: [{ url, sha512, size: file.length }], path: url, sha512, releaseDate,
  // An old app refuses a package below the number that its home asks for. This one stays the last, for every later home.
  panelsBridgeVersion: Number.MAX_SAFE_INTEGER,
}));

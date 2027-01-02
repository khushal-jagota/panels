// The Mac releases on GitHub. NEVER make a release with another tag form: an app from before 2027 sees
// only the newest desktop-v release, and desktop-v0.0.11466 must stay that one. See ops/desktop/signing.md.
// Usage: node publish_mac.mjs FOLDER VERSION COMMIT
import { execFileSync } from 'node:child_process';
import { readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';

const releases = `repos/${process.env.GITHUB_REPOSITORY}/releases`;
const isPublic = release => !release.draft && !release.prerelease;

function read(gh) {
  return gh(['api', '--paginate', `${releases}?per_page=100`, '--jq',
    '.[] | {id, tag_name, draft, prerelease, assets: [.assets[] | {name, size, state}]} | tojson'])
    .split('\n').filter(Boolean).map(line => JSON.parse(line));
}

/** Every file is there with its size, and no other file. */
function holds(release, sizes) {
  const names = Object.keys(sizes);
  return release.assets.length === names.length && names.every(name => release.assets.some(asset =>
    asset.name === name && asset.state === 'uploaded' && asset.size > 0 && asset.size === sizes[name]));
}

/** The list can show a change a moment late. The release itself does not. Null: it does not exist any more. */
function releaseNow(gh, id) {
  try { return JSON.parse(gh(['api', `${releases}/${id}`])); }
  catch (error) {
    if (/\(HTTP 404\)/.test(error.stderr)) return null;
    throw error;
  }
}

/** A failed try can leave a draft. Nobody sees a draft, so only a public release counts, and a draft is made new. */
async function publishRelease(gh, wait, tag, files, commit, title, notes) {
  const sizes = Object.fromEntries(files.map(file => [file.split('/').at(-1), statSync(file).size]));
  const withTag = () => read(gh).filter(release => release.tag_name === tag);
  // GitHub can show a change a moment later.
  const find = async (what, found) => {
    for (let turn = 0; turn < 5; turn++) {
      const release = withTag().find(found);
      if (release) return release;
      await wait(3_000);
    }
    throw new Error(`${tag}: GitHub shows no ${what} with all files.`);
  };
  const before = withTag();
  let published = before.some(release => !release.draft);
  for (const { id } of published ? [] : before) {
    const now = releaseNow(gh, id);
    if (!now) continue;
    if (!now.draft) { published = true; break; }
    if (now.tag_name !== tag) throw new Error(`Release ${id} has the tag ${now.tag_name}, not ${tag}. Nothing is deleted.`);
    gh(['api', '--method', 'DELETE', `${releases}/${id}`]);
  }
  if (!published) {
    gh(['release', 'create', tag, ...files, '--repo', process.env.GITHUB_REPOSITORY, '--draft', '--target', commit, '--title', title, '--notes', notes]);
    const { id } = await find('draft', release => release.draft && !before.some(old => old.id === release.id) && holds(release, sizes));
    gh(['api', '--method', 'PATCH', `${releases}/${id}`, '-F', 'draft=false', '-f', 'make_latest=true']);
  }
  await find('public release', release => isPublic(release) && holds(release, sizes));
}

export async function publish(gh, folder, version, commit, wait = delay) {
  const files = readdirSync(folder, { withFileTypes: true }).filter(entry => entry.isFile()).map(entry => join(folder, entry.name));
  await publishRelease(gh, wait, `mac-v${version}`, files, commit, `Regular Staff for Mac ${version}`,
    `The Regular Staff desktop app for Apple silicon Macs, signed and notarized. Built from ${commit}.`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const gh = args => execFileSync('gh', args, { encoding: 'utf8', stdio: 'pipe', maxBuffer: 64 << 20 });
  const given = process.argv.slice(2);
  if (given.length !== 3) throw new Error('Usage: publish_mac.mjs FOLDER VERSION COMMIT');
  await publish(gh, ...given);
}

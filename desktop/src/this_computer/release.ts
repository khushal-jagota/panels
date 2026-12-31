// The newest trusted desktop release: a home, or the machine code of a home
// elsewhere. The desktop build cannot import the server's check,
// server/environments/release/published_releases.ts, so this file repeats it.
// release.test.cjs runs the cases that the server and scripts/regular_staff_install.py also run.
import { words } from './system';

export const REPOSITORY = 'regularstaff/regular-staff';
const PREVIOUS_REPOSITORY = 'khushal-jagota/panels';
/** Only use links from the list fetched by repository ID. */
export function releaseRepository(link: unknown, tag: string): string | undefined {
  const name = typeof link === 'string' && /^https:\/\/github\.com\/([a-zA-Z0-9-]+\/(?!\.{1,2}(?:\/|$))[\w.-]+)\/releases\/tag\//.exec(link)?.[1];
  return name && link === `https://github.com/${name}/releases/tag/${tag}` ? name : undefined;
}

const PUBLICATION_WORKFLOW = '.github/workflows/publish-typescript-release.yml';
const PACKAGE_FILES = [
  ['linux_home', 'app.zip'],
  ['mac_home', 'mac-home.zip'],
  ['mac', 'mac.zip'],
  ['linux_executor', 'linux-executor.zip'],
] as const;
const GIB = 1024 ** 3;
/** ARCHIVE_MAX_* in server/environments/release/configuration.ts, and MAX_MAC_RUNTIME_* for machine code. */
export const PACKAGE_LIMITS = {
  linux_home: { packed: 4 * GIB, unpacked: 8 * GIB },
  linux_executor: { packed: 2 * GIB, unpacked: 4 * GIB },
  mac_home: { packed: 4 * GIB, unpacked: 8 * GIB },
  mac: { packed: 2 * GIB, unpacked: 4 * GIB },
} as const;

/** GitHub keeps the repository ID through a rename. */
const REPOSITORY_ID = '1308911820';
/** GitHub lists only the first 1,000 releases, and answers the next page with status 422. */
export const RELEASE_PAGES = 10;
export const REPOSITORY_API = `https://api.github.com/repositories/${REPOSITORY_ID}`;

// GitHub puts the owning repository ID in the asset URL. This path format is not guaranteed.
export function releaseAssetNumber(url: URL): boolean {
  if (url.username || url.password || url.origin !== 'https://release-assets.githubusercontent.com') return false;
  const id = /^\/github-production-release-asset\/(\d+)\//.exec(url.pathname)?.[1];
  if (!id) return false;
  if (id !== REPOSITORY_ID) throw new Error('The release file belongs to another repository.');
  return true;
}

/**
 * Release files have fixed addresses here, which need no API. The publisher,
 * server/environments/release/installation_files.ts, keeps the file that starts an install.
 */
const RELEASE_FILES = `https://github.com/${REPOSITORY}/releases/download`;
/** The file for the newest release, or for one revision. */
export const installationFile = (revision?: string) => `${RELEASE_FILES}/installation-files/${revision ?? 'newest'}.json`;

/** `mac_home` is a whole home. `mac` is the machine code, for a Mac that works for a home elsewhere. */
export type SetupPackage = keyof typeof PACKAGE_LIMITS;

/** What the setup needs to download and check one release package. */
export interface SetupRelease {
  assetId: number;
  address: string;
  /** The size of the package's ZIP, as the release states it. */
  size: number | null;
  archiveSha256: string;
  revision: string;
}

/** Read one path under the repository API. JSON by default, or a release asset's bytes as JSON. */
export type ReadGitHub = (path: string, accept?: string) => Promise<unknown>;

type Json = Record<string, unknown>;

const isObject = (value: unknown): value is Json =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const text = (value: unknown, pattern: RegExp): value is string =>
  typeof value === 'string' && pattern.test(value);
const SHA = /^[0-9a-f]{40}$/;
const DIGEST = /^[0-9a-f]{64}$/;
const COUNT = /^[1-9][0-9]*$/;

function refuse(release: Json, reason: string): never {
  throw new Error(`The download failed its safety check, so nothing was installed. (${String(release.tag_name).slice(0, 16)}: ${reason})`);
}

function assets(release: Json): Json[] {
  return Array.isArray(release.assets) ? release.assets.filter(isObject) : [];
}

/**
 * Check a release and its publication.json. Null when the release does not have the package.
 * An install from a fixed address has no release record. The address holds the tag and the file
 * name, so GitHub can give only that file of that release.
 */
function trustedRelease(listed: Json | null, publication: unknown, wanted: SetupPackage): SetupRelease | null {
  const original = isObject(publication) ? publication : {};
  const source = isObject(original.source_run) ? original.source_run : {};
  const { source_sha: sha, run_id: runId, run_attempt: attempt } = source;
  const tag = `server-${String(sha)}-${String(runId)}-${String(attempt)}`;
  const release = listed ?? { tag_name: tag };
  const recorded = source.repository;
  const publisher = original.publishing_run;
  const current = listed ? releaseRepository(listed.html_url, tag) : recorded;
  if (
    !text(recorded, /^[a-zA-Z0-9-]+\/(?!\.{1,2}(?:\/|$))[\w.-]+$/)
    || !current || (recorded !== current && recorded !== REPOSITORY && recorded !== PREVIOUS_REPOSITORY)
    || (publisher !== undefined && (!isObject(publisher) || publisher.repository !== recorded || publisher.workflow_ref !== source.workflow_ref))
    || source.event !== 'push'
    || source.ref !== 'refs/heads/main'
    || source.workflow_path !== PUBLICATION_WORKFLOW
    || source.workflow_ref !== `${recorded}/${PUBLICATION_WORKFLOW}@refs/heads/main`
    || !text(sha, SHA)
    || !text(runId, COUNT)
    || !text(attempt, COUNT)
    || (listed !== null && (listed.tag_name !== tag || listed.target_commitish !== sha))
    || original.publication_run_id !== Number(runId)
    || original.expires_at !== null
    || !isObject(original.manifest)
    || original.manifest.app_sha !== sha
  )
    refuse(release, 'its publication does not prove its source');
  for (const [key, name] of PACKAGE_FILES) {
    const entry = key === 'linux_home' ? original : (original[key] ?? null);
    if (entry === null) continue;
    if (
      !isObject(entry)
      || entry.artifact_source !== 'github-release'
      || !Number.isSafeInteger(entry.artifact_id)
      || listed !== null && !assets(listed).some((asset) => asset.id === entry.artifact_id && asset.name === name)
      || !text(entry.archive_sha256, DIGEST)
    )
      refuse(release, `its publication names another file as ${name}`);
  }
  const selected = wanted === 'linux_home' ? original : original[wanted];
  if (!isObject(selected)) return null;
  if (wanted === 'mac_home' || wanted === 'linux_home') {
    const apple = wanted === 'mac_home';
    const manifest = isObject(selected.manifest) ? selected.manifest : {};
    const contract = manifest.runtime_contract ?? null;
    if (contract === null) return null;
    if (
      !isObject(contract)
      || contract.version !== 2
      || contract.system !== (apple ? 'darwin' : 'linux')
      || contract.architecture !== (apple ? 'arm64' : 'x86_64')
      || apple && contract.role !== 'home'
      || manifest.app_sha !== sha
    )
      refuse(release, 'its server package is for another system or version');
  }
  const size = listed === null
    ? selected.artifact_size
    : assets(listed).find((item) => item.id === selected.artifact_id)!.size;
  return {
    assetId: selected.artifact_id as number,
    address: listed === null
      ? `${RELEASE_FILES}/${tag}/${PACKAGE_FILES.find(([key]) => key === wanted)![1]}`
      : `${REPOSITORY_API}/releases/assets/${String(selected.artifact_id)}`,
    size: typeof size === 'number' ? size : null,
    archiveSha256: selected.archive_sha256 as string,
    revision: sha,
  };
}

/**
 * The release that the file at the fixed address names. Null when only the list can tell: GitHub
 * gave no file, or the release does not have the package. A file that fails a check throws, and
 * never leads to the list.
 */
export function releaseAtFixedAddress(file: string | null, wanted: SetupPackage, revision?: string): SetupRelease | null {
  if (file === null) return null;
  let publication: unknown;
  try { publication = JSON.parse(file); } catch { publication = null; }
  if (!isObject(publication))
    throw new Error('The download failed its safety check, so nothing was installed. (The first file is not readable.)');
  const trusted = trustedRelease(null, publication, wanted);
  if (revision !== undefined && (publication.source_run as Json).source_sha !== revision)
    throw new Error('The download failed its safety check, so nothing was installed. (The first file names another version.)');
  return trusted;
}

/** Published server releases, newest first. GitHub's own list order is not that order. */
async function publishedReleases(read: ReadGitHub, revision?: string): Promise<Json[]> {
  const prefix = revision === undefined ? 'server-' : `server-${revision}-`;
  const found: { release: Json; published: number }[] = [];
  for (let page = 1; page <= RELEASE_PAGES; page++) {
    const listed = await read(`releases?per_page=100&page=${page}`);
    if (!Array.isArray(listed)) throw new Error('GitHub gave an answer that Regular Staff cannot read. Try again later.');
    for (const release of listed) {
      if (
        !isObject(release) || release.draft !== false || release.prerelease !== false
        || typeof release.tag_name !== 'string' || !release.tag_name.startsWith(prefix)
      ) continue;
      const published = typeof release.published_at === 'string' ? Date.parse(release.published_at) : NaN;
      if (!Number.isFinite(published)) refuse(release, 'it has no valid publication date');
      found.push({ release, published });
    }
    if (listed.length < 100) break;
  }
  return found.sort((a, b) => b.published - a.published).map(({ release }) => release);
}

/**
 * The newest trusted release with the package, of one revision if it is given. A release on the
 * way that fails a check stops the choice.
 */
export async function findRelease(read: ReadGitHub, wanted: SetupPackage, revision?: string): Promise<SetupRelease> {
  for (const release of await publishedReleases(read, revision)) {
    const proof = assets(release).find((asset) => asset.name === 'publication.json' || asset.name === 'release.json');
    if (!proof) continue;
    const publication = await read(`releases/assets/${String(proof.id)}`, 'application/octet-stream');
    const trusted = trustedRelease(release, publication, wanted);
    if (trusted) return trusted;
  }
  throw new Error(`There is no Regular Staff for this ${words.computer} yet.`);
}

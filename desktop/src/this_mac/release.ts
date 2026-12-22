// The newest trusted home release for an Apple Silicon Mac, found the way
// scripts/panels_install.py finds it. The desktop build cannot import that script or the
// server, so this file repeats its checks. A change to the trust rules there must change here.

const REPOSITORY = 'khushal-jagota/panels';
const PREVIOUS_REPOSITORY = 'khushal-jagota/headroom';
const PUBLICATION_WORKFLOW = 'publish-typescript-release.yml';
const ASSET_NAME = 'mac-home.zip';

/** The repository ID is the same before and after the rename. */
export const REPOSITORY_API = 'https://api.github.com/repositories/1308911820';

/** What the setup needs to download and check one home release. */
export interface MacHomeRelease {
  assetId: number;
  /** The size of `mac-home.zip`, as GitHub lists it. */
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

function refuse(message: string): never {
  throw new Error(message);
}

/** A release that can hold a home publication: a published `server-` release with publication.json. */
export function publicationAssetId(release: unknown): number | null {
  if (!isObject(release)) return null;
  const tag = typeof release.tag_name === 'string' ? release.tag_name : '';
  if (release.draft || release.prerelease || !tag.startsWith('server-')) return null;
  const asset = assets(release).get('publication.json');
  return typeof asset?.id === 'number' ? asset.id : null;
}

function assets(release: Json): Map<string, Json> {
  const list = Array.isArray(release.assets) ? release.assets.filter(isObject) : [];
  return new Map(list.map((item) => [String(item.name), item]));
}

/**
 * Check a release and its publication.json, and return the home archive it names.
 * Every mismatch refuses: a release that claims to be a publication must be exactly one.
 */
export function trustedMacHomeRelease(release: Json, publication: unknown): MacHomeRelease {
  const original = isObject(publication) ? publication : {};
  const source = isObject(original.source_run) ? original.source_run : {};
  const tag = String(release.tag_name);
  const repository = source.repository;
  const sha = source.source_sha;
  const runId = source.run_id;
  const attempt = source.run_attempt;
  const workflowPath = `.github/workflows/${PUBLICATION_WORKFLOW}`;
  if (
    (repository !== REPOSITORY && repository !== PREVIOUS_REPOSITORY)
    || source.event !== 'push'
    || source.ref !== 'refs/heads/main'
    || source.workflow_path !== workflowPath
    || source.workflow_ref !== `${String(repository)}/${workflowPath}@refs/heads/main`
    || !text(sha, SHA)
    || !text(runId, COUNT)
    || !text(attempt, COUNT)
    || tag !== `server-${sha}-${runId}-${attempt}`
    || release.target_commitish !== sha
    || original.publication_run_id !== Number(runId)
    || original.artifact_source !== 'github-release'
    || !('expires_at' in original)
    || original.expires_at !== null
  )
    refuse('The release identity differs from its trusted publication.');
  const selected = isObject(original.mac_home) ? original.mac_home : original;
  const manifest = isObject(selected.manifest) ? selected.manifest : {};
  const contract = isObject(manifest.runtime_contract) ? manifest.runtime_contract : {};
  if (contract.system !== 'darwin' || contract.architecture !== 'arm64')
    refuse('The release target differs from this Mac.');
  if (contract.version !== 2) refuse('The release is not a sealed Node home release.');
  if (contract.role !== 'home') refuse('The release must be a Mac home release.');
  const revision = manifest.app_sha;
  if (!text(revision, SHA)) refuse('The publication receipt has no exact application revision.');
  const digest = selected.archive_sha256;
  if (!text(digest, DIGEST)) refuse('The publication receipt has no valid archive SHA256.');
  const asset = assets(release).get(ASSET_NAME);
  const artifactId = selected.artifact_id;
  if (
    revision !== sha
    || selected.artifact_source !== 'github-release'
    || typeof artifactId !== 'number'
    || !Number.isInteger(artifactId)
    || artifactId <= 0
    || artifactId !== asset?.id
  )
    refuse('The release identity differs from its trusted publication.');
  return {
    assetId: artifactId,
    size: typeof asset.size === 'number' ? asset.size : null,
    archiveSha256: digest,
    revision,
  };
}

/**
 * The release choice: of the published `server-` releases with a publication.json, the one
 * published last. GitHub does not list releases strictly by publication time.
 */
export function newestPublishedRelease(releases: readonly unknown[]): Json | null {
  const published = (release: Json): number => Date.parse(String(release.published_at ?? release.created_at)) || 0;
  return releases
    .filter((release): release is Json => publicationAssetId(release) !== null)
    .reduce<Json | null>((newest, release) => (newest && published(newest) >= published(release) ? newest : release), null);
}

/** The newest permanent trusted home release, from every page of GitHub's release list. */
export async function findMacHomeRelease(read: ReadGitHub): Promise<MacHomeRelease> {
  const releases: unknown[] = [];
  for (let page = 1; ; page++) {
    const listed = await read(`releases?per_page=100&page=${page}`);
    if (!Array.isArray(listed)) refuse('GitHub answered the release list in an unknown form.');
    releases.push(...listed);
    if (listed.length < 100) break;
  }
  const newest = newestPublishedRelease(releases);
  if (!newest) refuse('No Regular Staff release for this Mac exists yet.');
  return trustedMacHomeRelease(
    newest,
    await read(`releases/assets/${publicationAssetId(newest)}`, 'application/octet-stream'),
  );
}

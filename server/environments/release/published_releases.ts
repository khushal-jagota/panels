/**
 * The one server check that trusts and chooses a published release. `scripts/regular_staff_install.py`
 * and `desktop/src/this_computer/release.ts` cannot import it. `testing/published_releases.json` holds
 * the cases that all of them must answer alike.
 */
import { is_record } from '../../core/records.ts';
import { PUBLICATION_RECEIPT_NAMES } from './configuration.ts';
import {
  PREVIOUS_RELEASE_REPOSITORY,
  RELEASE_REPOSITORY,
  TRUSTED_RELEASE_WORKFLOW,
  UntrustedRelease,
} from './source.ts';

type Json = Record<string, unknown>;
export interface ReleasePackage {
  readonly system: 'linux' | 'darwin';
  readonly role: 'home' | 'executor';
}
export interface TrustedPublication {
  readonly payload: Json;
  /** The part of the payload that describes the package for this system. */
  readonly selected: Json;
  readonly proof_artifact_id: number;
  readonly artifact_id: number;
  readonly archive_sha256: string;
}
export interface PublishedReleaseQuery {
  readonly repository: string;
  readonly package: ReleasePackage;
  /** Only releases of this exact revision. */
  readonly revision?: string;
  readonly proof_artifact_id?: number;
  /** One page of GitHub's release list, of 100 entries. */
  readonly read_page: (page: number) => Promise<unknown>;
  readonly read_proof: (artifact_id: number) => Promise<unknown>;
}

/** GitHub lists only the first 1,000 releases, 100 on a page. It refuses each page after them. */
export const RELEASE_LIST_PAGES = 10;

const PACKAGE_FILES = [
  [null, 'app.zip'],
  ['mac_home', 'mac-home.zip'],
  ['mac', 'mac.zip'],
  ['linux_executor', 'linux-executor.zip'],
] as const;
const text = (value: unknown, pattern: RegExp): value is string =>
  typeof value === 'string' && pattern.test(value);
const SHA = /^[0-9a-f]{40}$/;
const DIGEST = /^[0-9a-f]{64}$/;
const COUNT = /^[1-9][0-9]*$/;

function records(value: unknown): Json[] {
  if (!Array.isArray(value) || !value.every(is_record))
    throw new Error('GitHub answered the release list in an unknown form.');
  return value;
}

/** Published server releases, newest first. GitHub's own list order is not the publication order. */
async function candidates(query: PublishedReleaseQuery): Promise<Json[]> {
  const releases: Json[] = [];
  for (let page = 1; page <= RELEASE_LIST_PAGES; page++) {
    const listed = records(await query.read_page(page));
    releases.push(...listed);
    if (listed.length < 100) break;
  }
  const prefix = query.revision === undefined ? 'server-' : `server-${query.revision}-`;
  return releases
    .filter(
      (release) =>
        release.draft === false &&
        release.prerelease === false &&
        typeof release.tag_name === 'string' &&
        release.tag_name.startsWith(prefix),
    )
    .map((release) => {
      const published_at_ms =
        typeof release.published_at === 'string' ? Date.parse(release.published_at) : NaN;
      if (!Number.isFinite(published_at_ms)) refuse(release, 'it has no valid publication date');
      return { release, published_at_ms };
    })
    .sort((a, b) => b.published_at_ms - a.published_at_ms)
    .map(({ release }) => release);
}

function refuse(release: Json, reason: string): never {
  throw new UntrustedRelease(
    `The release ${String(release.tag_name).slice(0, 16)} failed its trust check: ${reason}.`,
  );
}

function require_trusted_identity(release: Json, payload: Json, repository: string): void {
  const source = is_record(payload.source_run) ? payload.source_run : {};
  const manifest = is_record(payload.manifest) ? payload.manifest : {};
  const { source_sha: sha, run_id, run_attempt, repository: recorded } = source;
  const publisher = payload.publishing_run;
  // Old receipts keep the name at publication. Only the numbered list can establish a current name.
  const current =
    repository === RELEASE_REPOSITORY
      ? typeof release.html_url === 'string' &&
        /^https:\/\/github\.com\/([a-zA-Z0-9-]+\/(?!\.{1,2}(?:\/|$))[\w.-]+)\/releases\/tag\//.exec(
          release.html_url,
        )?.[1]
      : repository;
  if (
    !current ||
    (repository === RELEASE_REPOSITORY &&
      release.html_url !== `https://github.com/${current}/releases/tag/${release.tag_name}`) ||
    (recorded !== current &&
      recorded !== repository &&
      !(repository === RELEASE_REPOSITORY && recorded === PREVIOUS_RELEASE_REPOSITORY)) ||
    (publisher !== undefined &&
      (!is_record(publisher) ||
        publisher.repository !== recorded ||
        publisher.workflow_ref !== source.workflow_ref)) ||
    source.workflow_path !== TRUSTED_RELEASE_WORKFLOW ||
    source.workflow_ref !== `${recorded}/${TRUSTED_RELEASE_WORKFLOW}@refs/heads/main` ||
    source.ref !== 'refs/heads/main' ||
    source.event !== 'push' ||
    !text(sha, SHA) ||
    !text(run_id, COUNT) ||
    !text(run_attempt, COUNT) ||
    release.tag_name !== `server-${sha}-${run_id}-${run_attempt}` ||
    release.target_commitish !== sha ||
    payload.publication_run_id !== Number(run_id) ||
    payload.expires_at !== null ||
    manifest.app_sha !== sha
  )
    refuse(release, 'its publication does not prove its source');
}

function trusted_packages(release: Json, payload: Json, assets: Json[]): Map<string, Json> {
  const packages = new Map<string, Json>();
  for (const [key, name] of PACKAGE_FILES) {
    const entry = key === null ? payload : (payload[key] ?? null);
    if (entry === null) continue;
    if (
      !is_record(entry) ||
      entry.artifact_source !== 'github-release' ||
      !Number.isSafeInteger(entry.artifact_id) ||
      !assets.some((asset) => asset.id === entry.artifact_id && asset.name === name) ||
      !text(entry.archive_sha256, DIGEST)
    )
      refuse(release, `its publication names another file as ${name}`);
    packages.set(name, entry);
  }
  return packages;
}

/** The package for one system, or null when the release has none. */
function package_for(
  release: Json,
  payload: Json,
  packages: Map<string, Json>,
  { system, role }: ReleasePackage,
): Json | null {
  if (role === 'executor')
    return packages.get(system === 'darwin' ? 'mac.zip' : 'linux-executor.zip') ?? null;
  const selected = packages.get(system === 'darwin' ? 'mac-home.zip' : 'app.zip');
  if (selected === undefined) return null;
  const manifest = is_record(selected.manifest) ? selected.manifest : {};
  const contract = manifest.runtime_contract ?? null;
  if (contract === null) return null;
  const sha = (payload.source_run as Json).source_sha;
  if (
    !is_record(contract) ||
    contract.version !== 2 ||
    contract.system !== system ||
    contract.architecture !== (system === 'darwin' ? 'arm64' : 'x86_64') ||
    (system === 'darwin' && contract.role !== 'home') ||
    manifest.app_sha !== sha
  )
    refuse(release, 'its server package is for another system or version');
  return selected;
}

/**
 * The newest published release that has the package. A release on the way that fails a check
 * stops the choice, because a release from nobody we trust must not pass unseen.
 */
export async function find_trusted_publication(
  query: PublishedReleaseQuery,
): Promise<TrustedPublication | null> {
  for (const release of await candidates(query)) {
    const assets = records(release.assets);
    const proof = assets.find((asset) => PUBLICATION_RECEIPT_NAMES.includes(asset.name));
    if (
      proof === undefined ||
      (query.proof_artifact_id !== undefined && proof.id !== query.proof_artifact_id)
    )
      continue;
    const payload = await query.read_proof(proof.id as number);
    if (!is_record(payload)) refuse(release, 'its publication is not readable');
    require_trusted_identity(release, payload, query.repository);
    const selected = package_for(
      release,
      payload,
      trusted_packages(release, payload, assets),
      query.package,
    );
    if (selected === null) continue;
    return {
      payload,
      selected,
      proof_artifact_id: proof.id as number,
      artifact_id: selected.artifact_id as number,
      archive_sha256: selected.archive_sha256 as string,
    };
  }
  return null;
}

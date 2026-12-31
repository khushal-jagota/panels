import { createHash } from 'node:crypto';
import { constants, createReadStream } from 'node:fs';
import type { Dirent } from 'node:fs';
import { access, lstat, readdir, readFile, readlink, stat } from 'node:fs/promises';
import { dirname, extname, join, relative, sep } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { path_is_within } from '../../core/path_containment.ts';
import type {
  AppManifest,
  AppValidationOptions,
  RuntimeContract,
  RuntimeTarget,
} from './contracts.ts';
import { AppValidationError } from './contracts.ts';
import {
  DIGEST_FILES_AT_ONCE,
  DIGEST_WHOLE_FILE_BYTES,
  FILE_CHUNK_BYTES,
  FOLDERS_READ_AT_ONCE,
  NODE_RUNTIME_EXECUTABLES,
  RUNTIME_CONTRACT_PATH,
  RUNTIME_INVENTORY_PATH,
} from './configuration.ts';
import { expand_path, resolved_path } from '../paths.ts';
import { parse_optional_runtime_contract } from '../updates/logic/runtime_contract.ts';
import { manifest_identity, require_runtime_target } from './logic/manifest.ts';
import { is_record } from '../../core/records.ts';
import { timed_step } from './step_times.ts';
export { validate_app_sha } from './logic/manifest.ts';

function missing(error: unknown): boolean {
  return (
    error instanceof Error &&
    'code' in error &&
    (error.code === 'ENOENT' || error.code === 'ENOTDIR')
  );
}
async function file(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isFile();
  } catch (error) {
    if (missing(error)) return false;
    throw error;
  }
}
function compare_names(a: string, b: string): number {
  const left = Array.from(a, (value) => value.codePointAt(0)!);
  const right = Array.from(b, (value) => value.codePointAt(0)!);
  for (let i = 0; i < Math.min(left.length, right.length); i++)
    if (left[i] !== right[i]) return left[i] - right[i];
  return left.length - right.length;
}
interface TreeEntry {
  readonly path: string;
  readonly is_link: boolean;
}
/** Asks the disk one time for each folder, because one question for each file takes much longer. */
async function app_tree(root: string): Promise<TreeEntry[]> {
  const folders = [root],
    lists = new Map<string, Dirent[]>();
  for (let start = 0; start < folders.length;) {
    const some = folders.slice(start, start + FOLDERS_READ_AT_ONCE);
    start += some.length;
    const found = await Promise.all(some.map((path) => readdir(path, { withFileTypes: true })));
    for (const [index, list] of found.entries()) {
      const folder = some[index]!;
      lists.set(folder, list);
      // A link to a folder is a link here, so the walk stays inside the package.
      for (const entry of list) if (entry.isDirectory()) folders.push(join(folder, entry.name));
    }
  }
  const entries: TreeEntry[] = [];
  const add = (folder: string): void => {
    for (const entry of lists.get(folder)!.sort((a, b) => compare_names(a.name, b.name))) {
      const path = join(folder, entry.name);
      entries.push({ path, is_link: entry.isSymbolicLink() });
      if (entry.isDirectory()) add(path);
    }
  };
  add(root);
  return entries;
}
export async function app_tree_paths(root: string): Promise<string[]> {
  return (await app_tree(root)).map(({ path }) => path);
}
async function assert_link(root: string, path: string): Promise<void> {
  const actual = await resolved_path(path);
  if (actual === root || !path_is_within(root, actual))
    throw new AppValidationError('app contains a symlink outside its root');
}
async function digest_tree(
  app: string,
  exclude_pytest_cache = false,
  include_python_cache_before_ns?: bigint,
): Promise<string> {
  const root = await resolved_path(app),
    digest = createHash('sha256'),
    included: string[] = [];
  for (const path of await app_tree_paths(root)) {
    if (path === join(root, 'manifest.json')) continue;
    const parts = relative(root, path).split(sep);
    if (exclude_pytest_cache && parts.includes('.pytest_cache')) continue;
    if (parts.includes('__pycache__') || ['.pyc', '.pyo'].includes(extname(path))) {
      if (include_python_cache_before_ns === undefined) continue;
      try {
        if ((await lstat(path, { bigint: true })).mtimeNs > include_python_cache_before_ns)
          continue;
      } catch (error) {
        if (missing(error)) continue;
        throw error;
      }
    }
    included.push(path);
  }
  // One stream for each small file takes about five times as long.
  for (let start = 0; start < included.length; start += DIGEST_FILES_AT_ONCE) {
    const entries = await Promise.all(
      included.slice(start, start + DIGEST_FILES_AT_ONCE).map(async (path) => {
        const info = await lstat(path);
        const is_hashed_file = info.isFile() && !path.split(sep).includes('.git');
        const whole =
          is_hashed_file && info.size <= DIGEST_WHOLE_FILE_BYTES ? await readFile(path) : null;
        return { path, info, is_hashed_file, whole };
      }),
    );
    for (const { path, info, is_hashed_file, whole } of entries) {
      const name = relative(root, path).split(sep).join('/');
      if (info.isSymbolicLink()) {
        await assert_link(root, path);
        digest.update(name + '\0SYMLINK\0' + (await readlink(path)) + '\0');
      } else if (is_hashed_file) {
        digest.update(name + '\0');
        if (whole) digest.update(whole);
        else
          for await (const chunk of createReadStream(path, { highWaterMark: FILE_CHUNK_BYTES }))
            digest.update(chunk);
        digest.update('\0');
      }
    }
  }
  return digest.digest('hex');
}
export function digest_app_source(root: string): Promise<string> {
  return timed_step('hash', () => digest_tree(root));
}
export function digest_app_artifact(root: string): Promise<string> {
  return timed_step('hash', () => digest_tree(root, true));
}
export function validate_app_tree(root: string): Promise<void> {
  return timed_step('check', () => check_tree(root));
}
async function check_tree(root: string): Promise<void> {
  for (const { path, is_link } of await app_tree(root)) {
    if (relative(root, path).split(sep).includes('.git'))
      throw new AppValidationError('app must not contain Git metadata');
    if (is_link) await assert_link(root, path);
  }
}
async function validate_runtime_tree(root: string): Promise<void> {
  for (const names of NODE_RUNTIME_EXECUTABLES) {
    const found = [];
    for (const name of names) if (await file(join(root, name))) found.push(name);
    if (!found.length) throw new AppValidationError(`runtime file is missing: ${names[0]}`);
    for (const name of found) await assert_executable(root, name);
  }
}
async function assert_executable(root: string, name: string): Promise<void> {
  try {
    await access(join(root, name), constants.X_OK);
  } catch (error) {
    throw new AppValidationError(`runtime file is not executable: ${name}`, { cause: error });
  }
}
function decode(bytes: Uint8Array): unknown {
  return JSON.parse(new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes));
}
export async function validate_app_manifest(
  path: string,
  options: AppValidationOptions = {},
): Promise<AppManifest> {
  const input = expand_path(path);
  try {
    if ((await lstat(input)).isSymbolicLink())
      throw new AppValidationError(`app manifest must be a regular file: ${input}`);
  } catch (error) {
    if (!missing(error)) throw error;
  }
  const manifest_path = await resolved_path(input),
    root = dirname(manifest_path);
  if (!(await file(manifest_path)))
    throw new AppValidationError(`app manifest is missing: ${manifest_path}`);
  const marker = join(root, 'mac-runtime.json');
  let marker_exists = true;
  try {
    await stat(marker);
  } catch (error) {
    if (missing(error)) marker_exists = false;
    else throw error;
  }
  if (marker_exists) {
    const target = decode(await readFile(marker));
    if (!is_record(target)) throw new TypeError('runtime target manifest must be an object');
    if (options.expected_target === undefined) {
      if (target.role === 'executor')
        throw new AppValidationError('an executor artifact cannot replace a home');
    } else
      require_runtime_target(
        {
          system: target.platform,
          architecture: target.architecture,
          role: target.role,
        } as RuntimeTarget,
        options.expected_target,
      );
  } else if (options.expected_target !== undefined)
    throw new AppValidationError('executor artifact lacks its target manifest');
  try {
    await stat(join(root, '.git'));
    throw new AppValidationError('app root must not contain Git metadata');
  } catch (error) {
    if (!missing(error)) throw error;
  }
  let raw: unknown;
  try {
    raw = decode(await readFile(manifest_path));
  } catch (error) {
    if (
      error instanceof SyntaxError ||
      error instanceof TypeError ||
      (error instanceof Error && 'code' in error)
    )
      throw new AppValidationError('app manifest is not valid JSON');
    throw error;
  }
  const identity = manifest_identity(raw, options.expected_sha);
  const value = raw as Record<string, unknown>;
  let artifact_matches =
    options.verify_artifact_digest === false ||
    identity.artifact_digest === (await digest_app_artifact(root));
  if (!artifact_matches)
    artifact_matches =
      identity.artifact_digest ===
      (await digest_tree(root, true, (await stat(manifest_path, { bigint: true })).mtimeNs));
  if (!artifact_matches)
    throw new AppValidationError('app artifact digest does not match its manifest');
  await validate_app_tree(root);
  let contract: RuntimeContract | null;
  try {
    contract = parse_optional_runtime_contract(value.runtime_contract);
    if (contract !== null) {
      if (!isDeepStrictEqual(decode(await readFile(join(root, RUNTIME_CONTRACT_PATH))), contract))
        throw new Error('manifest runtime contract differs from payload');
      const inventory = await readFile(join(root, RUNTIME_INVENTORY_PATH));
      if (createHash('sha256').update(inventory).digest('hex') !== contract.inventory_sha256)
        throw new Error('runtime inventory differs from contract');
    }
  } catch (error) {
    if (error instanceof Error)
      throw new AppValidationError(`invalid runtime contract: ${error.message}`);
    throw error;
  }
  if (options.require_runtime) {
    if (contract === null)
      throw new AppValidationError('app lacks a runtime contract; republish the app');
    await validate_runtime_tree(root);
  }
  return { ...identity, runtime_contract: contract };
}

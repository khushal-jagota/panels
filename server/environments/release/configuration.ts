import { BUILT_IN_MANIFESTS } from '../../drivers/built_in_manifests.ts';

const DRIVER_RELEASE_FILES = BUILT_IN_MANIFESTS.flatMap(
  ({ manifest }) => manifest.install?.release_files ?? [],
);
/** Driver files outside server/, such as a driver's own scripts. */
export const DRIVER_SOURCE_FILES = DRIVER_RELEASE_FILES.filter(
  (path) => !path.startsWith('server/'),
);
/** Only the build of a Mac home reads this file. */
export const MAC_START_PROGRAM_FILE = 'server/environments/release/mac_start_program.zip';
/** The iPhone app, the tests and the packed start program. No package reads them. */
export function unused_in_packages(path: string): boolean {
  const parts = path.split('/');
  return (
    path === MAC_START_PROGRAM_FILE ||
    parts[0] === 'ios' ||
    parts.includes('tests') ||
    /\.test\.[cm]?[jt]s$/.test(path)
  );
}
/**
 * In node_modules. node-gyp writes installation paths into the first two. ssh2 goes on without its
 * compiled files, which differ in each build.
 */
export const PRODUCTION_PACKAGE_EXCLUDED_PATHS: readonly string[] = [
  'better-sqlite3/build/Makefile',
  'better-sqlite3/build/config.gypi',
  'ssh2/lib/protocol/crypto/build',
  'cpu-features/build',
];
/** In node_modules. Node refuses TypeScript there, and reads source maps only with a flag that we do not set. */
export const NEVER_LOADED_PACKAGE_FILE = /\.(?:[cm]?ts|map)$/;
/**
 * A package and the files of a release have these names until each installed copy knows the later
 * ones. The readers accept both, so that a later release can use only the later names.
 */
export const APP_FORMAT = 'panels-app-v1' as const;
export const APP_FORMATS: readonly unknown[] = [APP_FORMAT, 'regular-staff-app-v1'];
export const APP_ARCHIVE_NAME = 'panels-app.tar.gz';
export const APP_ARCHIVE_NAMES = [APP_ARCHIVE_NAME, 'regular-staff-app.tar.gz'] as const;
export const PUBLICATION_RECEIPT_NAME = 'publication.json';
/** An installed copy that knows only the first name does not see a release with the other one. */
export const PUBLICATION_RECEIPT_NAMES: readonly unknown[] = [
  PUBLICATION_RECEIPT_NAME,
  'release.json',
];
export const RUNTIME_CONTRACT_PATH = 'runtime/contract.json';
export const RUNTIME_INVENTORY_PATH = 'runtime/inventory.json';
export const BUNDLED_NODE_PATH = 'node/bin/node';
export const FILE_CHUNK_BYTES = 1024 * 1024;
/** Together they hold at most 4 MB in memory while a package is hashed. */
export const DIGEST_FILES_AT_ONCE = 16;
export const DIGEST_WHOLE_FILE_BYTES = 256 * 1024;
/** Each one is an open file, and a Mac can allow only 256 of them. */
export const FOLDERS_READ_AT_ONCE = 16;
export const ARCHIVE_GZIP_LEVEL = 1;
export const COMMAND_PROGRAMS = ['bin/staff', 'bin/panels'] as const;
/** Each one can have either name. */
export const NODE_RUNTIME_EXECUTABLES = [
  COMMAND_PROGRAMS,
  ['bin/regular-staff-launcher', 'bin/panels-launcher'],
] as const;
/** Files the Mac home build checks for in its own tree. An update never checks a new release against this list. */
export const NODE_RUNTIME_FILES = [
  'server/lifecycle/foreground_main.ts',
  'server/lifecycle/managed_main.ts',
  'server/lifecycle/application.ts',
  'server/lifecycle/stop_main.ts',
  'server/stalls/watchdog_main.ts',
  'server/conversation/usage/usageWorker.ts',
  ...DRIVER_SOURCE_FILES,
  'server/environments/release/launcher_main.ts',
  'server/environments/release/archive_unpack_main.ts',
  'server/environments/updates/interruption_capture_main.ts',
  'server/environments/updates/restore_main.ts',
  'server/environments/updates/schema_step_main.ts',
  'server/environments/updates/service_files_main.ts',
  'server/environments/backup/stopped_check.ts',
  'server/server_move/state_copy_main.ts',
  'server/executor/machine/connections/read_main.ts',
  'server/environments/updates/snapshot_main.ts',
  'server/environments/updates/snapshot_stage_main.ts',
  'server/environments/updates/snapshot_verify_main.ts',
  'server/environments/updates/installer/main.ts',
  'server/package.json',
  'server/package-lock.json',
  'server/node_modules/fastify/package.json',
  'server/node_modules/koffi/package.json',
  'server/node_modules/better-sqlite3/package.json',
  ...DRIVER_RELEASE_FILES.filter((path) => path.startsWith('server/')),
] as const;
export const SHARED_RUNTIME_FILES = ['web/dist/index.html'] as const;

/** Finite archive budgets. Disk reserve is checked before each spool batch. */
export const ARCHIVE_MAX_COMPRESSED_BYTES = 4 * 1024 ** 3;
export const ARCHIVE_MAX_EXPANDED_BYTES = 8 * 1024 ** 3;
export const ARCHIVE_MAX_MEMBER_BYTES = 4 * 1024 ** 3;
export const ARCHIVE_MAX_ENTRIES = 250_000;
export const ARCHIVE_MAX_METADATA_ENTRY_BYTES = 1024 ** 2;
export const ARCHIVE_MAX_METADATA_BYTES = 64 * 1024 ** 2;
export const ARCHIVE_MAX_DEPTH = 64;
export const ARCHIVE_SPACE_RESERVE_BYTES = 1024 ** 3;
export const ARCHIVE_SPOOL_BATCH_BYTES = 1024 ** 2;
export const ARCHIVE_STREAM_CHUNK_BYTES = 64 * 1024;
export const ARCHIVE_MAX_MESSAGE_BYTES = 64 * 1024;

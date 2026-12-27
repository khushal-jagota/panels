/** Makes the files that homes download, and puts the Mac app of GBrain in its package. No home calls it. */
import { createHash } from 'node:crypto';
import { chmod, cp, mkdir, mkdtemp, readdir, realpath, rm, writeFile } from 'node:fs/promises';
import { availableParallelism } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { constants, zstdCompressSync } from 'node:zlib';
import { create } from 'tar';
import type { ReleaseExecution, RuntimeTarget } from '../environments/release/contracts.ts';
import { MAC_HOME_MINIMUM_OS } from '../environments/release/mac_home_configuration.ts';
import { collect_mac_home_inventory } from '../environments/release/mac_home_native.ts';
import { complete_node_runtime } from '../environments/release/native_inventory.ts';
import { run_release_command } from '../environments/release/process.ts';
import { PACKAGED_HELPER_APP } from './mac/helper_app.ts';
import {
  PINNED,
  folder_sha256,
  read_gbrain_source,
  read_pinned_file,
  type PinnedFile,
} from './release_files.ts';

export const POSTGRES_PROGRAMS = [
  'createdb',
  'dropdb',
  'initdb',
  'pg_ctl',
  'pg_dump',
  'pg_isready',
  'pg_restore',
  'postgres',
];
/** The add-ons that GBrain creates, and the parts that each new Postgres database loads. */
const POSTGRES_ADD_ONS = ['btree_gin', 'pg_prewarm', 'pg_trgm', 'pgcrypto', 'plpgsql', 'vector'];
const POSTGRES_MODULES = [...POSTGRES_ADD_ONS, 'dict_snowball'];

/** Only `make_programs_main.ts` calls it, once for each GBrain version. */
export async function make_memory_programs(
  file: string,
  target: RuntimeTarget,
  execution: ReleaseExecution,
): Promise<PackedFacts> {
  const system = target.system === 'linux' ? 'linux' : 'darwin';
  const library_end = system === 'linux' ? '.so' : '.dylib';
  const work = await mkdtemp(join(dirname(file), '.memory-programs-'));
  const root = join(work, 'packed');
  const run = async (argv: readonly string[], cwd?: string, environment = {}) =>
    (
      await run_release_command(
        argv,
        {
          timeout_seconds: null,
          cwd,
          environment: { PATH: '/usr/local/bin:/usr/bin:/bin', LANG: 'C', ...environment },
        },
        execution,
      )
    ).stdout;
  const unpack = async (file: PinnedFile, strip: number): Promise<string> =>
    open(file.name, await read_pinned_file(file, execution.signal), strip);
  const open = async (name: string, bytes: Buffer, strip: number): Promise<string> => {
    const archive = join(work, name);
    const folder = `${archive}.d`;
    await writeFile(archive, bytes);
    await mkdir(folder);
    await run(['tar', '-xf', archive, '-C', folder, `--strip-components=${strip}`]);
    return folder;
  };
  try {
    const [gbrain, source, postgres, pgvector] = await Promise.all([
      unpack(PINNED.gbrain.files[system], 0),
      open('gbrain-source.tar.gz', await read_gbrain_source(execution.signal), 1),
      unpack(PINNED.postgres.files[system], 1),
      unpack(PINNED.pgvector.files.source, 1),
    ]);
    // Without OPTFLAGS the compiler tunes for the build machine. LLVM is not in this Postgres.
    const make = [
      'make',
      `-j${availableParallelism()}`,
      'OPTFLAGS=',
      'with_llvm=no',
      `PG_CONFIG=${join(postgres, 'bin/pg_config')}`,
      ...(system === 'darwin'
        ? [`PG_SYSROOT=${(await run(['xcrun', '--show-sdk-path'])).trim()}`]
        : []),
    ];
    const compiler = system === 'darwin' ? { MACOSX_DEPLOYMENT_TARGET: MAC_HOME_MINIMUM_OS } : {};
    await run(make, pgvector, compiler);
    await run([...make, 'install'], pgvector, compiler);

    await mkdir(join(root, 'gbrain'), { recursive: true });
    await cp(join(gbrain, 'gbrain'), join(root, 'gbrain/gbrain'));
    await chmod(join(root, 'gbrain/gbrain'), 0o755);
    const skills = join(root, 'gbrain/skills');
    await cp(join(source, 'skills'), skills, { recursive: true });
    if (folder_sha256(skills) !== PINNED.gbrain.skills.sha256)
      throw new Error(`The skills of GBrain have another checksum: ${folder_sha256(skills)}`);

    const kept = join(root, 'postgres');
    const programs = POSTGRES_PROGRAMS.map((name) => join('bin', name));
    const modules = POSTGRES_MODULES.map((name) => join('lib', name + library_end));
    for (const name of [...programs, ...modules]) await keep(postgres, kept, name);
    // Only the libraries that these files load. The others include some with a stricter license.
    const libraries = await readdir(join(postgres, 'lib'));
    const queue = [...programs, ...modules];
    const seen = new Set(queue);
    for (const name of queue) {
      const words = await run(
        system === 'linux'
          ? ['readelf', '-d', join(postgres, name)]
          : ['/usr/bin/otool', '-L', join(postgres, name)],
      );
      for (const [needed] of words.matchAll(/[\w.+-]+(?:\.so|\.dylib)[\w.]*/g)) {
        const path = join('lib', basename(needed));
        if (!libraries.includes(basename(needed)) || seen.has(path)) continue;
        seen.add(path);
        queue.push(path);
        await keep(postgres, kept, path);
      }
    }
    const share = join(postgres, 'share');
    for (const name of await readdir(share))
      if (!['doc', 'extension', 'man'].includes(name))
        await cp(join(share, name), join(kept, 'share', name), { recursive: true });
    for (const name of await readdir(join(share, 'extension')))
      if (
        POSTGRES_ADD_ONS.some(
          (add_on) => name === `${add_on}.control` || name.startsWith(`${add_on}--`),
        )
      )
        await keep(share, join(kept, 'share'), join('extension', name));
    for (const name of ['COPYRIGHT', 'LICENSE', 'dependency-notices'])
      await cp(join(postgres, name), join(kept, name), { recursive: true });
    await cp(join(pgvector, 'LICENSE'), join(root, 'pgvector-LICENSE'));
    // Nobody can look into the packed file later, so this looks at each program and library now.
    if (system === 'linux')
      await complete_node_runtime(root, execution, { ...target, role: 'executor' });
    else await collect_mac_home_inventory(root, execution);
    return await pack_programs(root, file);
  } finally {
    await rm(work, { recursive: true, force: true });
  }
}
/** Two of the facts that `release.json` holds. */
interface PackedFacts {
  readonly sha256: string;
  readonly bytes: number;
}
export async function pack_programs(root: string, file: string): Promise<PackedFacts> {
  const files = (await create({ cwd: root, portable: true }, ['.']).concat()) as Buffer;
  const packed = zstdCompressSync(files, {
    params: {
      [constants.ZSTD_c_compressionLevel]: 19,
      [constants.ZSTD_c_nbWorkers]: availableParallelism(),
      [constants.ZSTD_c_enableLongDistanceMatching]: 1,
      // A home can unpack this without a setting. A larger one is refused there.
      [constants.ZSTD_c_windowLog]: 27,
    },
  });
  await writeFile(file, packed);
  return { sha256: createHash('sha256').update(packed).digest('hex'), bytes: packed.length };
}
/** The home offers a Mac for iMessage and Apple Contacts only if its package has this app. */
export async function add_mac_helper(app_root: string, execution: ReleaseExecution): Promise<void> {
  const file = PINNED.gbrain.files.helper;
  if (!file) return;
  const folder = dirname(join(app_root, PACKAGED_HELPER_APP));
  const archive = join(folder, file.name);
  await mkdir(folder);
  await writeFile(archive, await read_pinned_file(file, execution.signal));
  // Only `ditto` keeps the signature of an app as it is.
  await run_release_command(
    ['/usr/bin/ditto', '-x', '-k', archive, folder],
    { timeout_seconds: null },
    execution,
  );
  await rm(archive);
}
/** A library name is often a link to the full version. The package holds one plain file. */
async function keep(from: string, to: string, name: string): Promise<void> {
  await mkdir(dirname(join(to, name)), { recursive: true });
  await cp(await realpath(join(from, name)), join(to, name));
}

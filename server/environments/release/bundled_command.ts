import { createHash } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, join, relative } from 'node:path';

export const COMMAND_ENTRYPOINT = 'server/cli/main.ts';
/** These run servers, updates and scheduled jobs. They start from the source, without the bundle. */
export const COMMANDS_FROM_SOURCE = ['serve', 'restart', 'stalls', 'environment', 'executor'];
const BUNDLE = 'server/cli/bundled_command.mjs';
/** The part of esbuild that the build uses. The release's own packages hold esbuild. */
interface Bundler {
  build(options: object): Promise<{ outputFiles: { contents: Uint8Array }[] }>;
}
interface PluginBuild {
  onResolve(
    options: { filter: RegExp },
    found: (file: { path: string; kind: string; importer: string }) => object | undefined,
  ): void;
  onLoad(options: { filter: RegExp }, found: (file: { path: string }) => Promise<object>): void;
}

function source_place(source: string, place: string): string {
  if (!source.includes('import.meta.')) return '';
  return (
    `const source_url = new URL(${JSON.stringify(place)}, bundle_url).href;` +
    `const source_directory = require('node:url').fileURLToPath(new URL('.', source_url)).slice(0, -1);`
  );
}

/**
 * Node strips the types of up to 180 files at each start, and that is most of the time of a short
 * command. Returns the digest of the bundle.
 */
export async function write_bundled_command(root: string): Promise<string> {
  const { build } = createRequire(join(root, 'server/package.json'))('esbuild') as Bundler;
  const {
    outputFiles: [bundle],
  } = await build({
    absWorkingDir: root,
    entryPoints: [COMMAND_ENTRYPOINT],
    outfile: BUNDLE,
    write: false,
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: 'node22.18',
    keepNames: true,
    logLevel: 'error',
    // Node keeps each import that is not a type import.
    tsconfigRaw: { compilerOptions: { target: 'esnext', verbatimModuleSyntax: true } },
    // A module in the bundle still finds the files beside its own source. See source_place.
    define: { 'import.meta.url': 'source_url', 'import.meta.dirname': 'source_directory' },
    banner: {
      js: "import { createRequire as bundle_require } from 'node:module';\nconst bundle_url = import.meta.url;\nconst require = bundle_require(bundle_url);",
    },
    plugins: [
      {
        name: 'release-source',
        setup(plugin: PluginBuild) {
          // These load only on use, so the bundle leaves them where they are. The command never
          // starts a driver, and bin/panels does not start the last two here.
          plugin.onResolve({ filter: /./ }, ({ path, kind, importer }) => {
            if (kind !== 'dynamic-import') return undefined;
            if (!path.startsWith('.')) return { path, external: true };
            const file = join(dirname(importer), path);
            return importer.startsWith(join(root, 'server/drivers/')) ||
              /\/(?:cli\/operator_commands|executor\/machine\/cli)\.ts$/.test(file)
              ? { path: './' + relative(join(root, 'server/cli'), file), external: true }
              : undefined;
          });
          plugin.onLoad({ filter: /\.ts$/ }, async ({ path }) => {
            const source = await readFile(path, 'utf8');
            const place = relative(join(root, 'server/cli'), path);
            return {
              loader: 'ts',
              contents: source_place(source, place) + source.replace(/^#!.*/, ''),
            };
          });
        },
      },
    ],
  });
  await writeFile(join(root, BUNDLE), bundle!.contents);
  return createHash('sha256').update(bundle!.contents).digest('hex');
}

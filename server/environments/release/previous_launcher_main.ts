import '../../core/take_settings.ts';
import { createWriteStream, existsSync } from 'node:fs';
import { mkdir, rm, stat, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { extract } from 'tar';
import { every_form, INSTALLED_NAMES } from '../../installation/names.ts';
import { GitHubUpdateProvider } from '../updates/provider.ts';
import { MAC_RUNTIME_ARCHIVE_NAME } from '../updates/machine/configuration.ts';
import { with_zip_member } from '../updates/zip.ts';
import { hash_archive } from './archive.ts';
import { MAC_HOME } from './contracts.ts';
import { signing_release_repository } from './source.ts';

if (process.argv.length !== 3) throw new Error('Expected a new work directory');
const repository = signing_release_repository(process.env);
const work = resolve(process.argv[2]!);
await mkdir(work, { mode: 0o700 });
const zip = join(work, 'mac.zip');
const archive = join(work, MAC_RUNTIME_ARCHIVE_NAME);
const token = process.env.GH_TOKEN;
const token_file = token ? join(work, 'release-token') : null;
try {
  if (token_file && token) await writeFile(token_file, token, { mode: 0o600, flag: 'wx' });
  const provider = new GitHubUpdateProvider(repository, token_file, { target: MAC_HOME });
  const release = await provider.available();
  const mac = release?.mac;
  if (!mac || mac.artifact_source !== 'github-release')
    throw new Error('The published Mac home has no permanent machine package.');
  await provider.download_artifact(mac.artifact_id, zip);
  await with_zip_member(zip, MAC_RUNTIME_ARCHIVE_NAME, (input) =>
    pipeline(input, createWriteStream(archive, { flags: 'wx' })),
  );
  if (
    (await stat(archive)).size !== mac.archive_size ||
    (await hash_archive(archive)) !== mac.archive_sha256
  )
    throw new Error('The previous Mac machine archive differs from its publication.');
  await extract({
    cwd: work,
    file: archive,
    strict: true,
    filter: (path) => /^launcher\//.test(path),
  });
  const launcher = every_form(INSTALLED_NAMES.mac_joined_machine_app)
    .map((name) => join(work, 'launcher', name))
    .find((path) => existsSync(path));
  if (!launcher) throw new Error('The previous launcher is missing.');
  console.log(launcher);
} finally {
  if (token_file) await rm(token_file, { force: true });
  await rm(zip, { force: true });
  await rm(archive, { force: true });
}

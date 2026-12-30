/** Settings that send the `git` and `gh` of one agent through the relay. No file of the person changes. */
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { CALLER_PREFIX, gh_token } from './contracts.ts';
import type { CommitAuthor } from './contracts.ts';

const GIT_HOSTS = ['github.com', 'gist.github.com'];

export interface RelayPlace {
  readonly socket: string;
  readonly port: number;
  readonly certificate_file: string;
}
export function git_settings(place: RelayPlace, caller: string): Array<[string, string]> {
  const proxy = `127.0.0.1:${place.port}`;
  const settings = GIT_HOSTS.flatMap((host): Array<[string, string]> => [
    [`http.https://${host}/.proxy`, `http://${CALLER_PREFIX}${caller}@${proxy}`],
    [`http.https://${host}/.proxyAuthMethod`, 'basic'],
    [`http.https://${host}/.sslCAInfo`, place.certificate_file],
    [`http.https://${host}/.sslVerify`, 'true'],
    // An empty value ends the list of helpers, so a login of the person never joins in.
    [`credential.https://${host}.helper`, ''],
    [`url.https://${host}/.insteadOf`, `git@${host}:`],
    [`url.https://${host}/.insteadOf`, `ssh://git@${host}/`],
  ]);
  // Git compares these letter by letter, so each form that a person can copy has its own line.
  for (const form of ['github.com:', 'ssh://git@github.com:22/', 'ssh://git@ssh.github.com:443/'])
    settings.push(['url.https://github.com/.insteadOf', form]);
  // Git also saves the login of a proxy, and on a Mac that would go to the Keychain.
  return [...settings, [`credential.http://${proxy}.helper`, '']];
}
/** Git reads these after every settings file, also when a program calls it by its full path. */
export function git_environment(
  settings: ReadonlyArray<readonly [string, string]>,
): Record<string, string> {
  return {
    GIT_CONFIG_COUNT: String(settings.length),
    ...Object.fromEntries(
      settings.flatMap(([key, value], index) => [
        [`GIT_CONFIG_KEY_${index}`, key],
        [`GIT_CONFIG_VALUE_${index}`, value],
      ]),
    ),
    GIT_TERMINAL_PROMPT: '0',
    // Without this, cargo has its own Git that reads none of these settings.
    CARGO_NET_GIT_FETCH_WITH_CLI: 'true',
  };
}
/** The commits of a cloud computer whose home names no GitHub account. Nobody can own this address. */
const NO_ACCOUNT: CommitAuthor = { name: 'Regular Staff', email: 'noreply@regular-staff.invalid' };
/** This takes the place of the person's settings file, because the settings above win over a repository. */
export async function write_commit_author(
  file: string,
  author: CommitAuthor | null,
  home: string,
): Promise<Record<string, string>> {
  const { name, email } = author ?? NO_ACCOUNT;
  const lines = [
    '[include]',
    ...['.config/git/config', '.gitconfig'].map(
      (own) => `path = ${JSON.stringify(join(home, own))}`,
    ),
    '[user]',
    `name = ${JSON.stringify(name)}`,
    `email = ${JSON.stringify(email)}`,
  ];
  await writeFile(file, lines.join('\n') + '\n', { mode: 0o600 });
  return { GIT_CONFIG_GLOBAL: file };
}
/**
 * `gh` takes the socket only from its settings folder. The login stands in a file there and not in
 * GH_TOKEN, because other programs read that name and would send it to GitHub.
 */
export async function write_gh_settings(
  folder: string,
  place: RelayPlace,
  caller: string,
  personal_folder: string,
): Promise<Record<string, string>> {
  await mkdir(folder, { recursive: true, mode: 0o700 });
  const personal = await readFile(join(personal_folder, 'config.yml'), 'utf8').catch(() => '');
  const kept = personal
    .split('\n')
    .filter((line) => !/^(?:http_unix_socket|version)\s*:/.test(line));
  await writeFile(
    join(folder, 'config.yml'),
    [`version: "1"`, `http_unix_socket: ${JSON.stringify(place.socket)}`, ...kept, ''].join('\n'),
    { mode: 0o600 },
  );
  const hosts = await readFile(join(personal_folder, 'hosts.yml'), 'utf8').catch(() => '');
  const token = JSON.stringify(gh_token(caller));
  await writeFile(
    join(folder, 'hosts.yml'),
    `github.com:\n    git_protocol: https\n    user: regular-staff\n    oauth_token: ${token}\n    users:\n        regular-staff:\n            oauth_token: ${token}\n` +
      other_hosts(hosts),
    { mode: 0o600 },
  );
  return { GH_CONFIG_DIR: folder, GH_NO_UPDATE_NOTIFIER: '1', GH_PROMPT_DISABLED: '1' };
}
/** The same settings with the name of one account behind the caller. `gh` gets a copy in `folder`. */
export async function settings_for_account(
  environment: NodeJS.ProcessEnv,
  account: string,
  folder: string,
): Promise<Record<string, string> | null> {
  const caller = new RegExp(`${CALLER_PREFIX}([^.@"]+\\.[^.@"%]+)`, 'g');
  const found = Object.entries(environment).filter(
    ([name, value]) => name.startsWith('GIT_CONFIG_VALUE_') && value?.includes(CALLER_PREFIX),
  );
  const { GH_CONFIG_DIR: own } = environment;
  if (!found.length || !own) return null;
  const name = encodeURIComponent(account);
  for (const file of ['config.yml', 'hosts.yml']) {
    const text = await readFile(join(own, file), 'utf8');
    await writeFile(join(folder, file), text.replace(caller, `$&@${name}`), { mode: 0o600 });
  }
  return {
    // Git reads this name out of an address first, and the relay reads it a second time.
    ...Object.fromEntries(
      found.map(([key, value]) => [
        key,
        value!.replace(caller, `$&%40${encodeURIComponent(name)}`),
      ]),
    ),
    GH_CONFIG_DIR: folder,
  };
}
/** The connection is for github.com. A GitHub Enterprise server keeps the login of this machine. */
function other_hosts(hosts: string): string {
  return hosts
    .split(/^(?=[^\s#])/m)
    .filter((entry) => /^[^\s#]/.test(entry) && !/^["']?github\.com["']?\s*:/i.test(entry))
    .map((entry) => entry.trimEnd() + '\n')
    .join('');
}

/** Turns an empty box into a joined machine. A try that fails leaves nothing to repair, because the next one gets a new box. */
import { createReadStream } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';
import {
  LINUX_EXECUTOR_ENTRYPOINT,
  LINUX_EXECUTOR_SERVICE_NAME,
} from '../../environments/linux_executor/configuration.ts';
import { RELEASE_REPOSITORY } from '../../environments/release/source.ts';
import type { LinuxExecutorJoinRequest } from '../../environments/linux_executor/contracts.ts';
import { default_linux_installation_root } from '../../environments/linux_executor/logic/paths.ts';
import { INSTALLED_NAMES } from '../../installation/names.ts';
import type { EmptyBox } from '../contracts.ts';
import { BoxRefusal } from '../host/contracts.ts';
import type { MachinePackage } from './package.ts';

const NODE = {
  folder: 'node-v22.24.0-linux-x64',
  sha256: '041b90ba23e6cdf953295aa9eb437e4eba1e161eb492d52b63c1860ae428a463',
};
const FOLDER = INSTALLED_NAMES.cloud_computer_folder.newest;
const LINK_PORT = 7070;
const LINK_TRIES = 10;
const LONGEST_REASON = 300;
const ARCHIVE = '/var/tmp/regular-staff-machine.tar.gz';
const JOIN_PROGRAM = 'server/environments/linux_executor/join_main.ts';

/** User services need these packages, and a user who counts as signed in. The image has neither. */
const prepare = ({ sha256, revision }: MachinePackage): string => `set -eu
sudo -n sh -s -- "$(id -un)" "$(id -u)" >&2 <<'ROOT'
set -eu
export DEBIAN_FRONTEND=noninteractive
apt-get update -qq -o Acquire::Retries=5
apt-get install -y -qq -o Acquire::Retries=5 libpam-systemd dbus-user-session polkitd
apt-get install -y -qq --no-install-recommends -o Acquire::Retries=5 cron
mkdir -p /var/lib/systemd/linger
: > "/var/lib/systemd/linger/$1"
systemctl start "user@$2"
systemctl enable --now cron
# Without this file the box still works, and cron still starts its services again.
curl -fsSL --retry 5 --retry-all-errors --max-time 60 -o /root/keep_running.sh "https://raw.githubusercontent.com/${RELEASE_REPOSITORY}/${revision}/scripts/panels_keep_running.sh" \
  && sh /root/keep_running.sh "$1" || true
ROOT
root="$HOME/${FOLDER}"
mkdir -m 700 "$root" "$root/node" "$root/first"
cd "$root"
echo "${sha256}  ${ARCHIVE}" | sha256sum -c - >&2
curl -fsSL --retry 8 --retry-all-errors --retry-max-time 180 -o node.tar.gz "https://nodejs.org/dist/${NODE.folder.split('-')[1]}/${NODE.folder}.tar.gz"
echo "${NODE.sha256}  node.tar.gz" | sha256sum -c - >&2
tar -xzf node.tar.gz -C node --strip-components=1
rm node.tar.gz
tar -xzf "${ARCHIVE}" -C first
cat > link.sh <<LINK
unit="$HOME/.config/systemd/user/${LINUX_EXECUTOR_SERVICE_NAME}"
LINK
cat >> link.sh <<'LINK'
root="$(dirname "$0")"
# An update of the machine code writes its new folder into the unit.
runtime=$(sed -n 's/^Environment=.*PLAN_APP_ROOT=\\([^"]*\\)"*$/\\1/p' "$unit" 2>/dev/null | head -n 1)
[ -f "$runtime/${LINUX_EXECUTOR_ENTRYPOINT}" ] || runtime="$root/first"
exec "$root/node/bin/node" "$runtime/${LINUX_EXECUTOR_ENTRYPOINT}" executor link --listen "127.0.0.1:${LINK_PORT}" --socket "$root/link/home.sock"
LINK
printf '%s' "$HOME"
`;
const join = (home: string, request: LinuxExecutorJoinRequest): string => `set -eu
export XDG_RUNTIME_DIR="/run/user/$(id -u)"
# The home refuses this path. Its answer shows that the link carries requests now, and a join asks only once.
curl -sS -o /dev/null --retry 15 --retry-delay 1 --retry-all-errors --unix-socket "${home}/${FOLDER}/link/home.sock" http://home/
"${home}/${FOLDER}/node/bin/node" "${home}/${FOLDER}/first/${JOIN_PROGRAM}" <<'REQUEST'
${JSON.stringify(request)}
REQUEST
rm "${ARCHIVE}"
`;

export async function set_up_box(
  { seller, name, machine_id, open_link, signal }: EmptyBox,
  machine: MachinePackage,
  /** Each try makes a new one, and only its box ever has it. */
  new_credential: () => Promise<string>,
): Promise<void> {
  const run = async (what: string, script: string): Promise<string> => {
    signal.throwIfAborted();
    const { exit_code, stdout, stderr } = await seller.run(name, script);
    if (exit_code !== 0) throw new Error(`${what} failed. ${last_words(stderr, exit_code)}`);
    return stdout;
  };
  await seller.write(name, ARCHIVE, createReadStream(machine.path));
  const home = await run('The preparation of the cloud computer', prepare(machine));
  await seller.start_link(name, {
    command: ['/bin/sh', `${home}/${FOLDER}/link.sh`],
    port: LINK_PORT,
  });
  await when_listening(open_link, signal);
  await run(
    'The start of Regular Staff on the cloud computer',
    join(home, {
      archive: ARCHIVE,
      archive_sha256: machine.sha256,
      archive_size: machine.size,
      revision: machine.revision,
      home_url: `${home}/${FOLDER}/link/home.sock`,
      machine_id,
      credential: await new_credential(),
      root: default_linux_installation_root(home),
      home,
      node_executable: `${home}/${FOLDER}/node/bin/node`,
      isolated_providers: false,
      stay_awake_command: seller.stay_awake_command,
    }),
  );
}
function last_words(stderr: string, exit_code: number): string {
  const line = stderr.trim().split('\n').at(-1);
  return line ? line.slice(0, LONGEST_REASON) : `Its exit code was ${exit_code}.`;
}
/** The link program needs a moment before it listens. */
async function when_listening(open_link: () => Promise<void>, signal: AbortSignal): Promise<void> {
  for (let tries = 1; ; tries++)
    try {
      return await open_link();
    } catch (error) {
      if (!(error instanceof BoxRefusal) || tries === LINK_TRIES) throw error;
      if (error.kind !== 'other' && error.kind !== 'busy') throw error;
      await delay(1_000, undefined, { signal });
    }
}

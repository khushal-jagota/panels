/** The plan for a home that a person set up by hand in `<folder>/current`. It moves with all that is beside it. */
import { existsSync, lstatSync, readdirSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { agent_program_moves } from '../conversation/snapshot/account_folder.ts';
import type { HomeInstallHost } from './contracts.ts';
import type { HomeMovePlan } from './home_move.ts';
import { INSTALLED_NAMES } from './names.ts';
import { unit_directory } from './service_definition.ts';
import type { NameChange } from './saved_paths.ts';

const OLD = 'panels';
const NEW = 'regular-staff';
const SETTINGS: NameChange = { from: '.config/panels', to: '.config/regular-staff-home' };
/** Files of settings that a unit names. The last one holds a key and no settings. */
const SETTINGS_FILES = ['panels-live.env', 'panels-updates.env', 'panels-update-token'];
const UNIT_KINDS = ['.timer', '.socket', '.service', '.slice'];
/** The runner of GitHub beside the home. */
export const RUNNER = 'deployment-runner';

export function hand_move_plan(
  root: string,
  service: string,
  { system, account_home }: Pick<HomeInstallHost, 'system' | 'account_home'>,
): HomeMovePlan {
  const outer = dirname(root);
  if (system !== 'linux' || basename(root) !== 'current' || basename(outer) !== 'Panels')
    throw new Error(`The folder of this home has no old name: ${root}`);
  const at = (...names: string[]) => join(account_home, ...names);
  const new_outer = join(dirname(outer), 'RegularStaff');
  const joined = INSTALLED_NAMES.linux_joined_machine_folder;
  const folders = [
    { from: outer, to: new_outer },
    { from: at('panels-demo'), to: at('regular-staff-demo') },
    { from: at(SETTINGS.from), to: at(SETTINGS.to) },
    ...joined.earlier.map((name) => ({
      from: at('.local/share', name),
      to: at('.local/share', joined.newest),
    })),
    ...agent_program_moves(at('.local')),
  ].filter(({ from }) => lstatSync(from, { throwIfNoEntry: false })?.isDirectory());
  for (const { to } of folders)
    if (lstatSync(to, { throwIfNoEntry: false })) throw new Error(`This place is taken: ${to}`);
  const files = SETTINGS_FILES.filter((name) => existsSync(at(SETTINGS.from, name)));
  return {
    folders: [
      ...folders,
      ...files.map((name) => ({
        from: at(SETTINGS.to, name),
        to: at(SETTINGS.to, name.replace(OLD, NEW)),
      })),
    ],
    root: { from: root, to: join(new_outer, 'current') },
    service: { from: service, to: service.replace(new RegExp(`^${OLD}(?=-)`), NEW) },
    other_units: units_beside(service, account_home),
    by_hand: {
      settings_files: files
        .filter((name) => name.endsWith('.env'))
        .map((name) => at(SETTINGS.from, name)),
      links: [join(outer, RUNNER), at('.swiftpm')],
    },
  };
}
/** The timers go first, so none starts its service during the move. */
function units_beside(service: string, account_home: string): NameChange[] {
  const units = unit_directory(account_home);
  const { newest, earlier } = INSTALLED_NAMES.linux_joined_machine_service;
  const kind = (name: string) => UNIT_KINDS.findIndex((end) => name.endsWith(end));
  return readdirSync(units)
    .filter((name) => (name.startsWith(OLD + '-') || name === OLD + '.slice') && kind(name) >= 0)
    .filter(
      (name) => !name.startsWith(service + '.') && !lstatSync(join(units, name)).isSymbolicLink(),
    )
    .sort((a, b) => kind(a) - kind(b) || a.localeCompare(b))
    .map((from) => ({
      from,
      to: earlier.some((name) => name === from) ? newest : NEW + from.slice(OLD.length),
    }));
}

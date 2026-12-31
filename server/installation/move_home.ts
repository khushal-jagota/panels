/**
 * Moves a home that a person set up by hand to the new names, and gives each home that moved its old
 * names again. A person starts it. The work runs outside the home and outside the window, so the
 * window can close.
 *
 *   NODE move_home.ts HOME            shows the list and changes nothing
 *   NODE move_home.ts HOME --start    checks the backup, then moves the home
 *   NODE move_home.ts HOME --back     gives a home that moved its old names again
 */
import '../core/take_settings.ts';
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
} from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { check_snapshot } from '../environments/backup/evidence.ts';
import { ChildProcesses } from '../lifecycle/owned_processes.ts';
import { control_home, refuse_busy_home, type HomeControlDependencies } from './home_control.ts';
import { hand_move_plan, RUNNER } from './home_move_by_hand.ts';
import { HOME_MOVE_REPORT, read_home_move, type HomeMovePlan } from './home_move.ts';
import { start_home_move, start_home_way_back, unit_control } from './home_move_service.ts';
import { home_move_folder } from './names.ts';
import { production_home_control_dependencies } from './production.ts';
import { refusal_words } from './refusal_words.ts';
import { unit_directory } from './service_definition.ts';

const WAYS = ['', '--start', '--back', '--work'] as const;
type Way = (typeof WAYS)[number];
const NOT_STARTED = 'The move did not start. Nothing changed.';
const BACKUP_HOURS = 24;
const BACKUP_SECONDS = 1800;

async function plan_of(root: string, deps: HomeControlDependencies): Promise<HomeMovePlan> {
  const listed = await control_home({ command: 'list' }, deps);
  const home = listed.answer === 'homes' && listed.homes.find((home) => home.root === root);
  if (!home) throw new Error(`There is no Regular Staff home in ${root}.`);
  if (home.usual_folder) throw new Error('This home moves by itself, at the end of an Update.');
  return hand_move_plan(root, home.service, deps.host);
}
/** A job of GitHub that runs on this computer goes to its end first. */
function refuse_during_a_job(places: readonly string[]): void {
  if (process.platform !== 'linux') return;
  for (const pid of readdirSync('/proc').filter((name) => /^\d+$/.test(name))) {
    let command: string;
    try {
      command = readFileSync(`/proc/${pid}/cmdline`, 'utf8');
    } catch {
      continue;
    }
    if (command.includes('Runner.Worker') && places.some((path) => command.includes(path)))
      throw new Error('A job of GitHub runs on this computer now. Start again when it has ended.');
  }
}

/** The stop of the home would cut a backup off. */
export async function refuse_during_a_backup(
  plan: HomeMovePlan,
  { host, execution }: Pick<HomeControlDependencies, 'host' | 'execution'>,
): Promise<void> {
  const own = plan.service.from + '.backup.service';
  const { works } = unit_control(host, execution);
  for (const name of [own, ...plan.other_units.map(({ from }) => from)])
    if (/backup.*\.service$/.test(name) && (await works(name)))
      throw new Error(`A backup runs now: ${name}. Start again when it has ended.`);
}

/** The newest file of the last day that opens and is the file that the backup wrote. */
export async function good_backup(root: string, now_ms: number): Promise<string | null> {
  const backups = join(root, 'data/backups');
  const names = existsSync(backups) ? readdirSync(backups) : [];
  for (const name of names
    .filter((name) => name.startsWith('snapshot-'))
    .sort()
    .reverse()) {
    const path = join(backups, name);
    try {
      const { created_at } = JSON.parse(readFileSync(join(path, 'metadata.json'), 'utf8'));
      const age = now_ms - Date.parse(created_at);
      if (!(age >= 0 && age < BACKUP_HOURS * 3_600_000)) continue;
      if (!(await check_snapshot(path, 'verified'))) continue;
      const file = new DatabaseSync(`file:${join(path, 'database.sqlite')}?mode=ro&immutable=1`);
      try {
        const answer = file.prepare('PRAGMA integrity_check').get();
        if (Object.values(answer!)[0] === 'ok') return name;
      } finally {
        file.close();
      }
    } catch {
      // A backup that does not open is not a good one.
    }
  }
  return null;
}
async function check_backup(
  root: string,
  plan: HomeMovePlan,
  { host, execution, now_ms }: HomeControlDependencies,
  say: (text: string) => void,
): Promise<void> {
  say(
    'It looks for a good backup from the last 24 hours. This can take some minutes. The home still works.',
  );
  let good = await good_backup(root, now_ms());
  if (good === null) {
    say('There is none, so it makes one now. The home still works.');
    const unit = [plan.service.from + '.backup.service', 'panels-db-backup.service'].find((name) =>
      existsSync(join(unit_directory(host.account_home), name)),
    );
    if (unit === undefined) throw new Error('This home has no service for its backup.');
    await host.command(['systemctl', '--user', 'start', unit], execution, BACKUP_SECONDS);
    good = await good_backup(root, now_ms());
  }
  if (good === null) throw new Error('The new backup is not good.');
  say(`The backup is good: ${good}.`);
}
async function with_control<T>(action: (deps: HomeControlDependencies) => Promise<T>): Promise<T> {
  const child_processes = new ChildProcesses();
  const execution = { child_processes, signal: new AbortController().signal, deadline: null };
  try {
    return await action({
      ...(await production_home_control_dependencies(execution)),
      any_folder: true,
    });
  } finally {
    child_processes.seal();
    await child_processes.settled();
  }
}
/** Shows each new line of the report until the home works at one of its places. */
async function follow(folder: string, start: number): Promise<'moved' | 'went back' | null> {
  const report = join(folder, HOME_MOVE_REPORT);
  let shown = start;
  for (;;) {
    await delay(1_000);
    const text = existsSync(report) ? readFileSync(report, 'utf8') : '';
    for (const line of text.slice(shown).split('\n').filter(Boolean)) console.log(line);
    if (text.includes(NOT_STARTED, shown)) return null;
    shown = text.length;
    // An earlier try can have a result too.
    const ends = /works at its (new|old) place/.test(text.slice(start));
    const result = ends && read_home_move(folder)?.result;
    if (result) return result;
  }
}

export async function move_home(given: string, way: Way): Promise<number> {
  const root = realpathSync(resolve(given));
  const program = fileURLToPath(import.meta.url);
  if (way === '--back') {
    const folder = [root, dirname(root)]
      .map(home_move_folder)
      .find((folder) => read_home_move(folder) !== null);
    if (folder === undefined) throw new Error(`This home did not move: ${root}`);
    refuse_during_a_job([join(dirname(root), RUNNER)]);
    const shown = readFileSync(join(folder, HOME_MOVE_REPORT), 'utf8').length;
    await with_control((deps) => start_home_way_back(folder, deps));
    console.log(`You can close this window. The report: ${join(folder, HOME_MOVE_REPORT)}`);
    await follow(folder, shown);
    console.log('The home has its old names again.');
    return 0;
  }
  const plan = await with_control((deps) => plan_of(root, deps));
  const folder = home_move_folder(plan.folders[0]!.to);
  const report = join(folder, HOME_MOVE_REPORT);
  const places = [join(dirname(root), RUNNER)];
  if (way === '--work') {
    const say = (text: string) => {
      mkdirSync(folder, { recursive: true, mode: 0o700 });
      appendFileSync(report, `${new Date().toISOString()}  ${text}\n`, { mode: 0o600 });
    };
    try {
      await with_control(async (deps) => {
        await check_backup(root, plan, deps, say);
        refuse_during_a_job(places);
        await refuse_during_a_backup(plan, deps);
        await refuse_busy_home(root, deps);
        const { app_sha } = JSON.parse(readFileSync(join(root, 'app/manifest.json'), 'utf8'));
        await start_home_move(plan, app_sha, deps.host, deps.execution);
      });
      return 0;
    } catch (error) {
      say(`${NOT_STARTED} ${refusal_words(error)}`);
      return 1;
    }
  }
  console.log('Folders and files:');
  for (const { from, to } of plan.folders) console.log(`  ${from}\n    -> ${to}`);
  console.log('Services:');
  for (const { from, to } of [plan.service, ...plan.other_units]) console.log(`  ${from} -> ${to}`);
  refuse_during_a_job(places);
  if (way === '') {
    console.log('Nothing changed. Add --start to move the home.');
    return 0;
  }
  await with_control((deps) => refuse_during_a_backup(plan, deps));
  const shown = existsSync(report) ? readFileSync(report, 'utf8').length : 0;
  await with_control(({ host, execution }) =>
    host.command(
      ['systemd-run', '--user', '--quiet', '--collect', '--unit=regular-staff-move-check'].concat(
        process.execPath,
        program,
        root,
        '--work',
      ),
      execution,
      30,
    ),
  );
  console.log(`You can close this window. The report: ${report}`);
  const result = await follow(folder, shown);
  if (result === 'moved') {
    const node = join(plan.root.to, 'app/node/bin/node');
    const here = join(plan.root.to, 'app/server/installation/move_home.ts');
    console.log(
      `Good. The home has its new names.\nThe way back:\n${node} ${here} ${plan.root.to} --back`,
    );
    return 0;
  }
  if (result === 'went back')
    console.log('The home works again with its old names. Nothing is lost.');
  return 1;
}

const [given, way = ''] = process.argv.slice(2);
// After an update, the app folder of a home is a link.
if (process.argv[1] && fileURLToPath(import.meta.url) === realpathSync(process.argv[1]))
  if (given === undefined || !WAYS.includes(way as Way)) {
    console.error('Usage: move_home.ts HOME [--start | --back]');
    process.exitCode = 2;
  } else
    process.exitCode = await move_home(given, way as Way).catch((error: unknown) => {
      console.error(`Nothing changed. ${refusal_words(error)}`);
      return 1;
    });

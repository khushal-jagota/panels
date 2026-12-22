/**
 * The home of a Manager or of The Boss goes to another machine. The server asks for the list of the
 * home, takes what it has itself, and lets the old machine send the rest. It does this once while
 * the agent works, with every check that can refuse the move, and again after the stop.
 */
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { PlannerError } from '../core/contracts.ts';
import type { Database } from '../core/database/contracts.ts';
import { HOME_MACHINE_ID } from '../execution_identity.ts';
import { name_list, SHOWN_NAMES } from '../files/logic/name_list.ts';
import { unsafeEncoded } from '../files/logic/paths.ts';
import { home_files } from '../executor/logic/home_entries.ts';
import type { MovingHomes } from '../executor/moving_homes.ts';
import { HOME_ARRIVING_FOLDER, MAX_NAME_BYTES } from '../executor/machine/configuration.ts';
import type {
  HomeEntry,
  HomeMoveAnswer,
  HomePlace,
  HomeMoveQuestion,
  WorkMoveSourceRequest,
} from '../executor/wire.generated.ts';
import { read_machine } from '../machines/data.ts';
import { previous_manager_id } from '../managers/id_replacements.ts';
import { read_work } from './data.ts';
import { supervisor_id } from '../managers/supervisors.ts';
import { read_awaited_home } from './homes_data.ts';
import type { AwaitedHome } from './homes_data.ts';
import type { WorkMoveOwner } from './contracts.ts';

type HomeOwner = Exclude<WorkMoveOwner, { kind: 'ticket' }>;
export interface HomeMove {
  /** Before the stop. A refusal here leaves the agent at work. */
  prepare(from: string, to: string): Promise<void>;
  /** After the stop. The home is null when the old machine has none. */
  finish(from: string, to: string): Promise<{ home: AwaitedHome | null; note: string }>;
  end(): Promise<void>;
}
interface HomeMoveOptions {
  readonly database: Database;
  readonly homes: MovingHomes;
  readonly ask: (machine_id: string, request: WorkMoveSourceRequest) => Promise<HomeMoveAnswer>;
}

/** Null when each name can exist on the new machine. Otherwise the reason, with the names. */
function names_problem(entries: readonly HomeEntry[], place: HomePlace): string | null {
  const too_long: string[] = [];
  const unsafe: string[] = [];
  const alike = new Map<string, string[]>();
  const arriving = join(place.folder, HOME_ARRIVING_FOLDER);
  for (const { relative_path } of entries) {
    if (
      relative_path.split('/').some((part) => Buffer.byteLength(part) > MAX_NAME_BYTES) ||
      Buffer.byteLength(join(arriving, relative_path)) > place.path_limit
    )
      too_long.push(relative_path);
    if (relative_path.includes('\\') || unsafeEncoded.test(relative_path))
      unsafe.push(relative_path);
    let key = relative_path;
    if (place.ignores_unicode_form) key = key.normalize('NFC');
    if (place.ignores_case) key = key.toLowerCase();
    alike.set(key, [...(alike.get(key) ?? []), relative_path]);
  }
  const same = [...alike.values()].filter((paths) => paths.length > 1).flat();
  const reasons = [
    [same, 'These names differ only in capital letters or in Unicode form'],
    [too_long, 'These names are too long'],
    [unsafe, 'These names have a backslash or a percent code'],
  ] as const;
  const problems = reasons
    .filter(([names]) => names.length)
    .map(([names, reason]) => `${reason}: ${name_list(names)}.`);
  return problems.length ? problems.join(' ') : null;
}
const gigabytes = (bytes: number) => `${(bytes / 1024 ** 3).toFixed(1)} GB`;

export function begin_home_move(
  { database, homes, ask }: HomeMoveOptions,
  owner: HomeOwner,
): HomeMove {
  const owner_id = supervisor_id(owner);
  const machine_name = (id: string) => database.read((sql) => read_machine(sql, id).name);
  const previous =
    owner.kind === 'chief' ? null : database.read((sql) => previous_manager_id(sql, owner_id));
  const question = async (
    machine_id: string,
    step: HomeMoveQuestion['step'],
    after_stop = false,
  ): Promise<HomeMoveAnswer> =>
    ask(machine_id, {
      owner_kind: owner.kind,
      owner_id,
      home: {
        step,
        job_id: randomUUID(),
        after_stop,
        ...(previous === null ? {} : { previous_manager_id: previous }),
      },
    });
  let place: HomePlace | undefined;

  async function check(entries: readonly HomeEntry[], to: string): Promise<void> {
    const machine = machine_name(to);
    place ??= (await question(to, 'place')).place;
    if (place === undefined) throw new PlannerError('validation', `${machine} did not answer.`);
    const names = names_problem(entries, place);
    if (names !== null)
      throw new PlannerError(
        'validation',
        `The home cannot go to ${machine}. ${names} Rename them, then move again.`,
      );
    const bytes = (files: readonly { byte_count: number }[]) =>
      files.reduce((sum, file) => sum + file.byte_count, 0);
    const here = bytes(await homes.missing(owner_id, entries));
    const there = bytes(home_files(entries));
    // On the server's own machine, both copies are on one disk.
    const needs: [string, number, number][] =
      to === HOME_MACHINE_ID
        ? [['The server', here + there, await homes.free_bytes()]]
        : [
            ['The server', here, await homes.free_bytes()],
            [machine, there, place.free_bytes],
          ];
    for (const [name, needed, free] of needs)
      if (needed > free)
        throw new PlannerError(
          'validation',
          `${name} has too little free disk space for the home. It needs ${gigabytes(needed)}, and ${gigabytes(Math.max(0, free))} is free above the reserve of 1 GB.`,
        );
  }
  async function collect(from: string, to: string, after_stop: boolean) {
    const answer = await question(from, 'list', after_stop);
    const { list } = answer;
    if (list === undefined) {
      if (database.read((sql) => read_work(sql, owner)).conversation_id !== null)
        throw new PlannerError(
          'validation',
          `${machine_name(from)} has no home folder for this agent at "${answer.folder}". The home cannot move.`,
        );
      return { answer, list: null };
    }
    const entries = await homes.entries(owner_id, list.sha256);
    await check(entries, to);
    await homes.take_served(owner_id, entries);
    await question(from, 'send', after_stop);
    return { answer, list, entries };
  }
  const waiting = () => database.read((sql) => read_awaited_home(sql, owner_id));

  homes.begin(owner_id);
  return {
    async prepare(from, to) {
      const home = waiting();
      if (home === null) await collect(from, to, false);
      else await check(await homes.entries(owner_id, home.list.sha256), to);
    },
    async finish(from, to) {
      // The old machine never got this home, so the complete one is still here.
      const home = waiting();
      if (home !== null) return { home: { ...home, move_id: randomUUID() }, note: home.note };
      const collected = await collect(from, to, true);
      const { answer, list } = collected;
      if (list === null)
        return {
          home: null,
          note: `${machine_name(from)} has no home folder for this agent at "${answer.folder}", so none came. The agent starts with a new one.`,
        };
      const { entries } = collected;
      const missing = await homes.missing(owner_id, entries);
      if (missing.length)
        throw new PlannerError(
          'retry_later',
          `These files of the home did not arrive at the server: ${name_list(missing.map((file) => file.relative_path))}. Move again.`,
        );
      await homes.keep_only(owner_id, list, entries);
      const machine = machine_name(from);
      const special = answer.special_files ?? [];
      const note =
        `Your home folder came from ${machine}, where it was "${answer.folder}".` +
        (special.length
          ? ` These are no files, so they stayed on ${machine}: ${name_list(special.slice(0, SHOWN_NAMES), answer.special_files_count)}.`
          : '');
      return { home: { move_id: randomUUID(), list, note }, note };
    },
    end: async () => homes.end(owner_id, waiting() !== null),
  };
}

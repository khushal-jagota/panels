import { CLI_COMMAND } from '../cli/command_name.ts';
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { create_database_backup } from './backup/capture.ts';
import { restore_database_snapshot } from './backup/restore.ts';
import { put_home_place, read_home_place } from '../server_link/home_place.ts';
import { take_over_machines } from '../server_link/take_over.ts';
import { remove_home_setup } from '../home_setup/data.ts';
import { AppManifestValidationFailure } from './command_contracts.ts';
import { domain_error } from './operator_errors.ts';
import { is_object } from './updates/codec.ts';
import type {
  CurrentAppCommandDependencies,
  EnvironmentCommandArguments as Args,
  EnvironmentCommandResult as Result,
  HostEnvironmentCommandDependencies,
  OperatorPathInputs,
  TakeOverCommandDependencies,
} from './command_contracts.ts';
import { EnvironmentValidationError } from './registry/contracts.ts';
import type { EnvironmentManifest } from './registry/contracts.ts';
import {
  prepare_environment_instance,
  inspect_environment_instance,
  reset_environment_instance,
  remove_environment_instance,
} from './registry/materialize.ts';
import { manifest_to_json } from './registry/store.ts';
import { collect_vps_status } from './vps_status/collect.ts';
import {
  apply_cleanup_inventory,
  collect_cleanup_inventory,
  inventory_body,
} from './vps_status/cleanup.ts';

const success = (stdout: string, stderr = ''): Result => ({
  exit_code: 0,
  stdout: stdout + '\n',
  stderr,
});
const failed = (error: Error, stderr = ''): Result => ({
  exit_code: 1,
  stdout: '',
  failure_message: error.message,
  stderr_prefix: stderr,
});
const json = (value: unknown) => JSON.stringify(value);

export async function environment_status(
  args: Args['status'],
  deps: HostEnvironmentCommandDependencies,
): Promise<Result> {
  return deps.with_resources(async (resources) => {
    const config = deps.load_config();
    config.db_path = deps.admit_path(config.db_path);
    const payload = await collect_vps_status(config, resources.status_options);
    resources.require_active();
    return success(args.json ? json(payload) : `${payload.overall_state}: ${payload.collected_at}`);
  });
}
export async function environment_cleanup(
  args: Args['cleanup'],
  deps: HostEnvironmentCommandDependencies,
): Promise<Result> {
  return deps.with_resources(async (resources) => {
    const config = deps.load_config();
    config.db_path = deps.admit_path(config.db_path);
    const inventory = await collect_cleanup_inventory(config, resources.status_options);
    resources.require_active();
    const payload: Record<string, unknown> = { dry_run: !args.apply, ...inventory_body(inventory) };
    if (args.apply)
      payload.result = await apply_cleanup_inventory(inventory, resources.signal, deps.admit_path);
    resources.require_active();
    if (args.json) return success(json(payload));
    const lines = [args.apply ? 'applied cleanup' : 'cleanup dry run'];
    for (const candidate of inventory.candidates)
      lines.push(`${candidate.kind}: ${candidate.path}`);
    return success(lines.join('\n'));
  });
}
export async function environment_backup(
  args: Args['backup'],
  deps: OperatorPathInputs,
): Promise<Result> {
  try {
    const source = deps.admit_path(deps.expand_path(args.source_db)),
      backup = deps.admit_path(deps.expand_path(args.backup_dir));
    return success(await create_database_backup(source, backup, args.deployed_revision));
  } catch (error) {
    if (!domain_error(error)) throw error;
    return failed(error);
  }
}
function manifest_json(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
    throw new AppManifestValidationFailure('value', error.message);
  }
}
export async function environment_backup_current(
  args: Args['backup-current'],
  deps: CurrentAppCommandDependencies,
): Promise<Result> {
  let warning = '';
  try {
    const manifest_input = `${args.current_app || '.'}/manifest.json`;
    let manifest_path: string;
    let source: Buffer;
    try {
      const literal = isAbsolute(manifest_input)
        ? manifest_input
        : process.cwd() + '/' + manifest_input;
      manifest_path = deps.admit_path(literal);
      source = await readFile(manifest_path);
    } catch (error) {
      if (error instanceof Error && 'path' in error) Object.assign(error, { path: manifest_input });
      throw error;
    }
    const value = manifest_json(
      new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(source),
    );
    if (!is_object(value)) throw new TypeError('app manifest must be a mapping');
    if (!Object.hasOwn(value, 'app_sha')) throw new TypeError('app manifest is missing app_sha');
    const revision = (value as Record<string, unknown>).app_sha;
    if (typeof revision !== 'string') throw new TypeError('app manifest app_sha must be a string');
    if (!/^[0-9a-f]{40}$/.test(revision) || revision.length !== 40)
      throw new AppManifestValidationFailure(
        'value',
        'app SHA must be a 40-character lowercase Git SHA',
      );
    try {
      await deps.validate_app_manifest(manifest_path);
    } catch (error) {
      if (!domain_error(error, { runtime: false, plain: false })) throw error;
      warning = `Warning: ${error.message}. Backup will continue.\n`;
      if (deps.write_warning) {
        const output = warning;
        warning = '';
        await deps.write_warning(output);
      }
    }
    try {
      const data = join(dirname(resolve(args.current_app)), 'data');
      const source = deps.admit_path(deps.expand_path(args.source_db ?? join(data, 'planner.db'))),
        backup = deps.admit_path(deps.expand_path(args.backup_dir ?? join(data, 'backups')));
      return success(await create_database_backup(source, backup, revision), warning);
    } catch (error) {
      if (!domain_error(error)) throw error;
      return failed(error, warning);
    }
  } catch (error) {
    if (!domain_error(error, { plain: false })) throw error;
    return failed(error, warning);
  }
}
export async function environment_restore(
  args: Args['restore'],
  deps: OperatorPathInputs,
): Promise<Result> {
  let warning = '';
  try {
    const snapshot = args.live_stopped
      ? deps.admit_path(deps.expand_path(args.snapshot))
      : args.snapshot;
    const destination = args.live_stopped
      ? deps.admit_path(deps.expand_path(args.destination_db))
      : args.destination_db;
    await restore_database_snapshot(snapshot, destination, {
      live_stopped: args.live_stopped,
      keep_live_logins: true,
      async prepare_copy(copy, database) {
        if (!existsSync(database)) return;
        try {
          put_home_place(copy, await read_home_place(database));
        } catch (error) {
          warning =
            'Warning: the restore could not keep the move number and address of this home ' +
            `(${error instanceof Error ? error.message : String(error)}). ` +
            'Machines and apps can refuse this home. ' +
            'If they do, stop this home and every other copy of it, then run ' +
            `\`${CLI_COMMAND} environment take-over-machines\`.\n`;
        }
      },
    });
    // An update that goes back restores a snapshot too, and must keep an unfinished setup.
    remove_home_setup(destination);
    return success(args.destination_db, warning);
  } catch (error) {
    if (!domain_error(error)) throw error;
    return failed(error, warning);
  }
}
export async function environment_take_over_machines(
  args: Args['take-over-machines'],
  deps: TakeOverCommandDependencies,
): Promise<Result> {
  if (!args.yes)
    return failed(
      new Error(
        'Nothing changed. This makes the home in this folder the one that its machines accept. ' +
          'Stop every other copy of this home first, also on another computer. A copy that still ' +
          'runs loses each machine that changes over. To confirm, run the command again with --yes.',
      ),
    );
  try {
    const database = deps.admit_path(deps.expand_path(args.database));
    const { machine_name } = await take_over_machines(database, deps.home, deps.environment);
    return success(
      `This is the home now, and ${machine_name} is its own machine. Start the home.\n` +
        'At the same address, the joined machines connect again with no step on them. ' +
        'At a new address, run the line from Settings → Machines on each joined machine.',
    );
  } catch (error) {
    if (!domain_error(error)) throw error;
    return failed(error);
  }
}
async function registry_result(
  operation: () => Promise<EnvironmentManifest>,
  json_output: boolean,
  running?: boolean,
): Promise<Result> {
  let manifest: EnvironmentManifest;
  try {
    manifest = await operation();
  } catch (error) {
    if (!(error instanceof EnvironmentValidationError)) throw error;
    return failed(error);
  }
  if (!json_output)
    return success(
      `${manifest.kind} ${manifest.instance_id} prepared at ${manifest.instance_root}`,
    );
  try {
    return success(manifest_to_json(manifest, { running }));
  } catch (error) {
    if (!(error instanceof EnvironmentValidationError)) throw error;
    return failed(error);
  }
}
export const environment_prepare = (
  args: Args['prepare'],
  deps: OperatorPathInputs,
): Promise<Result> =>
  registry_result(() => prepare_environment_instance(args, undefined, deps.admit_path), args.json);
export const environment_inspect = (args: Args['inspect']): Promise<Result> =>
  registry_result(() => inspect_environment_instance(args), args.json);
export const environment_reset = (args: Args['reset'], deps: OperatorPathInputs): Promise<Result> =>
  registry_result(() => reset_environment_instance(args, undefined, deps.admit_path), args.json);
export const environment_remove = (
  args: Args['remove'],
  deps: OperatorPathInputs,
): Promise<Result> =>
  registry_result(
    () => remove_environment_instance(args, undefined, deps.admit_path),
    args.json,
    false,
  );

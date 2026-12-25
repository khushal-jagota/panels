import { CONNECTIONS_KEY_FILE, connection_paths } from '../connections/configuration.ts';
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import type { FastifyPluginAsync } from 'fastify';
import type { AreaServices } from '../core/authority/register.ts';
import type { Config } from '../core/config.ts';
import {
  APNS_KEY_FILE,
  is_loopback_address,
  UPDATE_TOKEN_FILE,
  VOICE_KEY_FILE,
} from '../core/moved_settings.ts';
import { update_repository_configuration } from '../core/config.ts';
import type { Database } from '../core/database/contracts.ts';
import type { WriteAdmission } from '../environments/write_admission.ts';
import type { OwnedOneShotChildren } from '../lifecycle/contracts.ts';
import { SERVER_MOVE_PROBE_TIMEOUT_SECONDS } from './configuration.ts';
import { HeldServerMove } from './held_service.ts';
import { ServerPackageCache, type ServerPackageSource } from './packages/cache.ts';
import { create_server_move_executor_routes, create_server_move_owner_routes } from './routes.ts';
import { ServerMoveCoordinator } from './service.ts';
import { state_copy_in_child } from './state_copy.ts';

export interface ServerMoveComposition {
  readonly coordinator: ServerMoveCoordinator;
  readonly held: HeldServerMove;
  readonly owner_routes: FastifyPluginAsync<AreaServices>;
  readonly executor_routes: FastifyPluginAsync;
}

export async function probe_new_address(origin: string, path: string): Promise<unknown> {
  const response = await fetch(new URL(path, origin), {
    redirect: 'error',
    headers: { accept: 'application/json' },
    signal: AbortSignal.timeout(SERVER_MOVE_PROBE_TIMEOUT_SECONDS * 1000),
  });
  if (response.status === 404) {
    await response.body?.cancel().catch(() => {});
    return null;
  }
  if (!response.ok) {
    await response.body?.cancel().catch(() => {});
    throw new Error(`The new address answered ${response.status}.`);
  }
  return response.json();
}

/**
 * The new service starts without the old one's variables, so each secret goes to the place where
 * the new server looks by itself. It travels like the other state files, on the same private path.
 */
export async function secrets_to_move(
  config: Pick<
    Config,
    'db_path' | 'apns' | 'voice_transcription_base_url' | 'voice_transcription_api_key'
  >,
  update_token: string | null,
): Promise<Record<string, Buffer>> {
  const secrets: Record<string, Buffer> = {};
  const connections_key = connection_paths(config.db_path).key;
  if (existsSync(connections_key)) secrets[CONNECTIONS_KEY_FILE] = await readFile(connections_key);
  if (config.apns) secrets[APNS_KEY_FILE] = await readFile(config.apns.key_path);
  if (update_token && existsSync(update_token))
    secrets[UPDATE_TOKEN_FILE] = await readFile(update_token);
  if (
    config.voice_transcription_api_key &&
    !is_loopback_address(config.voice_transcription_base_url)
  )
    secrets[VOICE_KEY_FILE] = Buffer.from(config.voice_transcription_api_key + '\n');
  return secrets;
}

export function create_server_move(input: {
  readonly config: Config;
  readonly database: Database;
  readonly data_directory: string;
  readonly database_path: string;
  readonly write_admission: WriteAdmission;
  readonly update_running: () => boolean;
  readonly package_source: ServerPackageSource | null;
  readonly children: OwnedOneShotChildren;
  readonly emit_change: () => void;
  readonly probe?: (origin: string, path: string) => Promise<unknown>;
}): ServerMoveComposition {
  const { config, data_directory } = input;
  const update_token = update_repository_configuration(process.env, data_directory)?.token_file;
  const coordinator = new ServerMoveCoordinator({
    database: input.database,
    data_directory,
    database_path: input.database_path,
    state_paths: () => ({
      server_root: data_directory,
      database_path: input.database_path,
      connections_key_path: connection_paths(config.db_path).key,
    }),
    settings: config.moved_settings,
    secrets: () => secrets_to_move(config, update_token ?? null),
    revision: config.app_sha,
    canonical_origin: config.trusted_ingress_canonical_origin,
    trusted_ingress:
      config.trusted_ingress_provider && config.trusted_ingress_allowed_login
        ? {
            provider: config.trusted_ingress_provider,
            allowed_login: config.trusted_ingress_allowed_login,
          }
        : null,
    write_admission: input.write_admission,
    update_running: input.update_running,
    packages: new ServerPackageCache(data_directory, input.package_source),
    copy_state: state_copy_in_child(input.children),
    probe: input.probe ?? probe_new_address,
    emit_change: input.emit_change,
  });
  const held = new HeldServerMove({
    database: input.database,
    data_directory,
    port: config.port,
    write_admission: input.write_admission,
  });
  held.recover();
  coordinator.recover();
  return {
    coordinator,
    held,
    owner_routes: create_server_move_owner_routes(coordinator, held),
    executor_routes: create_server_move_executor_routes(
      { config, database: input.database, data_directory },
      coordinator,
      held,
    ),
  };
}

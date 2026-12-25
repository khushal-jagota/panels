import type { Config } from '../core/config.ts';
import type { RequestCardRuntime } from '../request_cards/service.ts';
import type { OwnedChildProcesses } from '../lifecycle/contracts.ts';
import { describe_service } from './catalog/index.ts';
import { connection_paths } from './configuration.ts';
import { ConnectorClient } from './connector/client.ts';
import { open_connector_key, seal, unseal } from './connector/key.ts';
import { ConnectorProcess } from './connector/process.ts';
import type { Connector, ConnectorSettings } from './connector/process.ts';
import { remove_old_key_file } from './keys/old_store.ts';
import { restore_is_settled, unsettled_restore } from './restored.ts';
import { ConnectionOperations } from './service.ts';
import type { ConnectionRuntime } from './service.ts';

export function create_connections(
  runtime: RequestCardRuntime & { config: Config; child_processes: OwnedChildProcesses },
  programs: ConnectionRuntime['programs'] = {},
  start: (settings: () => ConnectorSettings) => Connector = (settings) =>
    new ConnectorProcess(runtime.child_processes, settings),
): ConnectionOperations {
  const { config, database } = runtime;
  const paths = connection_paths(config.db_path);
  const connector = start(() => ({
    directory: paths.directory,
    encryption_key: open_connector_key(database, paths, runtime.now()),
  }));
  return new ConnectionOperations({
    ...runtime,
    connector,
    programs,
    client: new ConnectorClient(connector),
    directory: paths.directory,
    service: describe_service,
    remove_old_key_file: () => remove_old_key_file(database, config),
    unsettled_restore: () => unsettled_restore(paths.directory),
    restore_is_settled: () => restore_is_settled(paths.directory),
    seal: (text) => seal(paths.key, text),
    unseal: (sealed) => unseal(paths.key, sealed),
  });
}

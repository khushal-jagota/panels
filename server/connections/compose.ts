import type { OpenDevice } from './messages/index.ts';
import type { Config } from '../core/config.ts';
import type { RequestCardRuntime } from '../request_cards/service.ts';
import type { OwnedChildProcesses } from '../lifecycle/contracts.ts';
import { describe_service } from './catalog/index.ts';
import { ConnectorClient } from './connector/client.ts';
import { ConnectorProcess } from './connector/process.ts';
import type { Connector, ConnectorSettings } from './connector/process.ts';
import type { SavedKeys } from './keys/index.ts';
import { restore_is_settled, unsettled_restore } from './restored.ts';
import { ConnectionOperations } from './service.ts';
import type { ConnectionRuntime } from './service.ts';
import { connection_paths, Vault } from './vault.ts';

export function create_connections(
  runtime: RequestCardRuntime & {
    config: Config;
    macs?: ConnectionRuntime['macs'];
    child_processes: OwnedChildProcesses;
    saved_keys: SavedKeys;
    availabilityChanged?(): void;
  },
  programs: ConnectionRuntime['programs'] = {},
  start: (settings: () => ConnectorSettings) => Connector = (settings) =>
    new ConnectorProcess(runtime.child_processes, settings),
  open_device?: OpenDevice,
): ConnectionOperations {
  const { config, database, saved_keys } = runtime;
  const { directory } = connection_paths(config.db_path);
  const vault = new Vault(database, config.db_path, runtime.now);
  const connector = start(() => ({
    directory,
    encryption_key: vault.open_for_connector(),
  }));
  return new ConnectionOperations({
    ...runtime,
    open_device,
    connector,
    vault,
    programs,
    client: new ConnectorClient(connector),
    directory,
    service: describe_service,
    remove_old_key_files: () => saved_keys.remove_old_key_files(),
    unsettled_restore: () => unsettled_restore(directory),
    restore_is_settled: () => restore_is_settled(directory),
    renewable_logins: () => vault.renewable_logins(),
    seal: (text) => database.write((tx) => vault.seal(tx, text)),
    unseal: (sealed) => vault.unseal(sealed),
  });
}

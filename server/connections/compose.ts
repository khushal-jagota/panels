import type { Config } from '../core/config.ts';
import type { RequestCardRuntime } from '../request_cards/service.ts';
import type { OwnedChildProcesses } from '../lifecycle/contracts.ts';
import { describe_service } from './catalog/index.ts';
import { connection_paths } from './configuration.ts';
import { ConnectorClient } from './connector/client.ts';
import { open_connector_key, seal, unseal } from './connector/key.ts';
import { ConnectorProcess } from './connector/process.ts';
import type { Connector, ConnectorSettings } from './connector/process.ts';
import { take_restored_mark } from './restored.ts';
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
  const connector = start(() => {
    const key = open_connector_key(database, paths);
    if (key.logins_lost)
      database.write((tx) =>
        tx.run(
          `UPDATE connection_accounts SET state='signed_out',connector_id=NULL,
            stopped_at=coalesce(stopped_at,?),updated_at=?`,
          [runtime.now(), runtime.now()],
        ),
      );
    return {
      directory: paths.directory,
      encryption_key: key.value,
    };
  });
  return new ConnectionOperations({
    ...runtime,
    connector,
    programs,
    client: new ConnectorClient(connector),
    directory: paths.directory,
    service: describe_service,
    was_restored: () => take_restored_mark(paths.directory),
    seal: (text) => seal(paths.key, text),
    unseal: (sealed) => unseal(paths.key, sealed),
  });
}

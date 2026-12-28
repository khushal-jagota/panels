/** The saved key that starts the cloud tasks of a Project, and the key requests that ask for one. */
import type { SchemaStepBody } from './contracts.ts';

export const cloud_start_keys_step: SchemaStepBody = {
  revision: 'ts_20270227_cloud_start_keys',
  apply(tx) {
    tx.run(
      'CREATE TABLE cloud_start_keys (project_id TEXT PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE, key_id TEXT NOT NULL REFERENCES connection_keys(key_id) ON DELETE CASCADE)',
    );
    tx.run(
      'CREATE TABLE cloud_start_key_requests (request_id TEXT PRIMARY KEY REFERENCES connection_key_requests(request_id) ON DELETE CASCADE, project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE)',
    );
  },
};

import type { ClientIdentity } from '../client_versions/contracts.ts';
import { is_record } from '../core/records.ts';

/**
 * The iPhone app leaves out a Manager with a null project, and cannot open its page. Empty text
 * works. Remove this when MINIMUM_SUPPORTED_BUILD reaches a build that accepts null.
 * It returns a copy, because navigation keeps the text of each row that it sends.
 */
export function readable_manager<Manager extends object>(
  client: ClientIdentity | null,
  manager: Manager,
): Manager {
  if (client?.kind !== 'ios' || !('project_id' in manager) || manager.project_id !== null)
    return manager;
  return { ...manager, project_id: '', ...('project' in manager ? { project: '' } : {}) };
}
/** An answer that is one Manager, or a list of them in `managers`. */
export function readable_managers(client: ClientIdentity | null, answer: unknown): unknown {
  if (!is_record(answer)) return answer;
  if (!Array.isArray(answer.managers)) return readable_manager(client, answer);
  return {
    ...answer,
    managers: answer.managers.map((row) => (is_record(row) ? readable_manager(client, row) : row)),
  };
}

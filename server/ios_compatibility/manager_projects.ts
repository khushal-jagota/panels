import type { ClientIdentity } from '../client_versions/contracts.ts';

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

import type { ClientIdentity } from '../client_versions/contracts.ts';

/**
 * The iPhone app leaves out a Manager with a null project, and cannot open its page. Empty text
 * works. Remove this when MINIMUM_SUPPORTED_BUILD reaches a build that accepts null.
 */
export function readable_manager_projects(
  client: ClientIdentity | null,
  managers: readonly object[],
): void {
  if (client?.kind !== 'ios') return;
  for (const manager of managers as { project_id?: string | null; project?: string | null }[]) {
    if (manager.project_id === null) manager.project_id = '';
    if (manager.project === null) manager.project = '';
  }
}

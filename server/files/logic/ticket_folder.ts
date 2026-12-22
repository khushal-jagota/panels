import { dirname, join } from 'node:path';

export const ARTIFACTS_DIRECTORY = 'artifacts';
export const BUILD_CACHE_DIRECTORY = 'build-cache';
export const WORKTREE_DIRECTORY = 'worktree';

export function ticket_folder(tickets_root: string, ticket_id: string): string {
  return join(tickets_root, ticket_id);
}
export function ticket_artifacts_folder(ticket_folder_path: string): string {
  return join(ticket_folder_path, ARTIFACTS_DIRECTORY);
}
export function ticket_worktree(ticket_folder_path: string): string {
  return join(ticket_folder_path, WORKTREE_DIRECTORY);
}
export function served_ticket_link(ticket_id: string, artifact_path: string): string {
  return `/files/tickets/${ticket_id}/${ARTIFACTS_DIRECTORY}/${artifact_path}`;
}
export function retired_ticket_folders(tickets_root: string): string {
  return join(dirname(tickets_root), '.ticket-retired');
}
export function workspace_machine_marker(tickets_root: string): string {
  return join(dirname(tickets_root), '.workspace-machine-id');
}

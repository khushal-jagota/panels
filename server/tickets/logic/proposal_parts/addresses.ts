/** Where a filed image, file or HTML part opens. It looks like any file of the Ticket. */
export const FILED_FOLDER = 'filed';

export function filed_address(ticket_id: string, stored_id: string, path: string): string {
  return `/files/tickets/${ticket_id}/${FILED_FOLDER}/${stored_id}/${encodeURIComponent(path.split('/').at(-1)!)}`;
}
/** A path inside the Ticket folder, also when the agent gave the full link to it. */
export function local_reference(ticket_id: string, reference: string): string {
  const prefix = `/files/tickets/${ticket_id}/`;
  const path = reference.replace(/^https?:\/\/[^/]+(?=\/files\/)/, '');
  return path.startsWith(prefix) ? path.slice(prefix.length) : reference;
}
/** The stored ID in a link to a copy that Panels keeps, as a local reference. */
export function filed_reference(local: string): string | null {
  const [folder, stored_id, name, ...rest] = local.split('/');
  return folder === FILED_FOLDER && stored_id && name && !rest.length ? stored_id : null;
}

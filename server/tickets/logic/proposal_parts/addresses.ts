/** Where a filed image, file or HTML part opens. It looks like any file of the Ticket. */
export const FILED_FOLDER = 'filed';

/** The stored ID finds the file. The name is only for the reader, and file links refuse a `%`. */
export function filed_address(ticket_id: string, stored_id: string, path: string): string {
  const name = path.split('/').at(-1)!.replaceAll('%', '_');
  return `/files/tickets/${ticket_id}/${FILED_FOLDER}/${stored_id}/${encodeURIComponent(name)}`;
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
/** Where the HTML of a design opens. */
export const design_address = (sha256: string) => `/files/stage-designs/${sha256}/card.html`;
/** Text can name a file as `artifacts/plan.html`. A reader outside the Ticket needs the address. */
export const open_text_links = (ticket_id: string, text: string) =>
  text.replace(/\]\((<?)(?=artifacts\/)/g, `]($1/files/tickets/${ticket_id}/`);

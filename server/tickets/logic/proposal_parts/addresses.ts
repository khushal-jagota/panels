/** Where a filed image, file or HTML part opens. It looks like any file of the Ticket. */
export const FILED_FOLDER = 'filed';

/** The stored ID finds the file. The name is only for the reader, and file links refuse a `%`. */
export const filed_address = (ticket_id: string, stored_id: string, path: string) =>
  `/files/tickets/${ticket_id}/${FILED_FOLDER}/${stored_id}/${filed_name(path)}`;
export function filed_name(path: string): string {
  const name = path.split('/').at(-1)!.replaceAll('%', '_');
  // Markdown ends an address at a bracket.
  return encodeURIComponent(name).replaceAll('(', '%28').replaceAll(')', '%29');
}
/** The address of HTML that Regular Staff keeps. An image line with it is a live page. */
export const FILED_PAGE = String.raw`/files/tickets/[^/\s()?]+/${FILED_FOLDER}/[^/\s()?]+/[^/\s()?]+\.html?`;
/** A path inside the Ticket folder, also when the agent gave the full link to it. */
export function local_reference(ticket_id: string, reference: string): string {
  const prefix = `/files/tickets/${ticket_id}/`;
  const path = reference.replace(/^https?:\/\/[^/]+(?=\/files\/)/, '');
  return path.startsWith(prefix) ? path.slice(prefix.length) : reference;
}
/** The whole address of a path inside the Ticket folder. Any other reference stays. */
export const whole_reference = (ticket_id: string, local: string) =>
  local.startsWith('artifacts/') ? `/files/tickets/${ticket_id}/${local}` : local;
/** The stored ID in a link to a copy that Regular Staff keeps, as a local reference. */
export function filed_reference(local: string): string | null {
  const [folder, stored_id, name, ...rest] = local.split('/');
  return folder === FILED_FOLDER && stored_id && name && !rest.length ? stored_id : null;
}
/** Where the HTML of a design opens. */
export const design_address = (sha256: string) => `/files/stage-designs/${sha256}/card.html`;
/** Text can name a file as `artifacts/plan.html`. A reader outside the Ticket needs the address. */
export const open_text_links = (ticket_id: string, text: string) =>
  text.replace(/\]\((<?)(?=artifacts\/)/g, `]($1/files/tickets/${ticket_id}/`);

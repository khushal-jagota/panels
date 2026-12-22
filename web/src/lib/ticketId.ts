import { TICKET_ID_PATTERN } from "../../../server/ticket_workspaces/ticket_id_pattern";

const WHOLE_TICKET_ID = new RegExp(`^${TICKET_ID_PATTERN}$`);

/** Whether text is a Ticket ID, by the server's own pattern. */
export function isTicketId(text: string): boolean {
  return WHOLE_TICKET_ID.test(text);
}

export { TICKET_ID_PATTERN };

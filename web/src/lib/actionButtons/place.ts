import type { Block } from "../pageKit";

/** These buttons stand above the list of Tickets, and all other parts of a page below it. */
export const standsAboveTickets = (block: Block): boolean => block.type === "buttons" && block.above_tickets === true;

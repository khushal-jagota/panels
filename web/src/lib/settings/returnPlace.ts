import { parseWorkspaceAddress, workspaceAddress } from "../workspaceAddress";

function ticketAt(hash: string): string | null {
  const selection = parseWorkspaceAddress(hash)?.selection;
  return selection?.kind === "ticket" ? selection.id : null;
}

let previous: string | null = null;
let current: string | null = null;

/** A sidebar action can delete a different Ticket without leaving this page. */
export function leaveDeletedTicket(id: string, managerId: string | null): void {
  const parent = workspaceAddress(managerId ? { kind: "manager", id: managerId } : { kind: "chief" });
  if (previous && ticketAt(previous) === id) previous = null;
  if (ticketAt(placeOutsideReview) === id) placeOutsideReview = parent;
  if (ticketAt(placeOutsideSettings) === id) placeOutsideSettings = parent;
  if (ticketAt(location.hash) === id) {
    current = null;
    location.replace(previous ?? parent);
  }
}

/** A deleted Manager has no page, so every remembered place on it becomes The Boss's page. */
export function leaveDeletedManager(id: string): void {
  const isGone = (hash: string) => {
    const selection = parseWorkspaceAddress(hash)?.selection;
    return selection?.kind === "manager" && selection.id === id;
  };
  const chief = workspaceAddress({ kind: "chief" });
  if (previous && isGone(previous)) previous = null;
  if (isGone(placeOutsideReview)) placeOutsideReview = chief;
  if (isGone(placeOutsideSettings)) placeOutsideSettings = chief;
  if (isGone(location.hash)) location.replace(chief);
}

/** Where "Back to Panels" goes: the last address outside Settings in this tab. */
let placeOutsideSettings = "#/workspace";
/** Where ⌘I goes back to from Review: the last address outside Review and Settings. */
let placeOutsideReview = "#/workspace";

const SETTINGS = /^#\/settings(?:[/?]|$)/;
const REVIEW = /^#\/review(?:[/?]|$)/;

export function rememberPlace(hash: string): void {
  if (SETTINGS.test(hash)) return;
  if (current && ticketAt(hash) !== ticketAt(current)) previous = current;
  current = hash;
  placeOutsideSettings = hash;
  if (!REVIEW.test(hash)) placeOutsideReview = hash;
}

export function returnPlace(): string {
  return placeOutsideSettings;
}

export function reviewReturnPlace(): string {
  return placeOutsideReview;
}

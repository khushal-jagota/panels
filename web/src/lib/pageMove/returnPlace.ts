import { goBackTo } from "./steps";
import { visit } from "./visit";
import { replacePage } from "./travel.svelte";
import { parseWorkspaceAddress, workspaceAddress } from "../workspaceAddress";

function ticketAt(hash: string): string | null {
  const selection = parseWorkspaceAddress(hash)?.selection;
  return selection?.kind === "ticket" ? selection.id : null;
}

let previous: string | null = null;
let current: string | null = null;

export function leaveDeletedTicket(id: string, managerId: string | null): void {
  const parent = workspaceAddress(managerId ? { kind: "manager", id: managerId } : { kind: "chief" });
  if (escapeTo && ticketAt(escapeTo) === id) escapeTo = null;
  if (previous && ticketAt(previous) === id) previous = null;
  if (ticketAt(placeOutsideReview) === id) placeOutsideReview = parent;
  if (ticketAt(placeOutsideSettings) === id) placeOutsideSettings = parent;
  if (ticketAt(location.hash) === id) {
    current = null;
    replacePage(previous ?? parent);
  }
}

export function leaveDeletedManager(id: string): void {
  const isGone = (hash: string) => {
    const selection = parseWorkspaceAddress(hash)?.selection;
    return selection?.kind === "manager" && selection.id === id;
  };
  const chief = workspaceAddress({ kind: "chief" });
  if (escapeTo && isGone(escapeTo)) escapeTo = null;
  if (previous && isGone(previous)) previous = null;
  if (isGone(placeOutsideReview)) placeOutsideReview = chief;
  if (isGone(placeOutsideSettings)) placeOutsideSettings = chief;
  if (isGone(location.hash)) replacePage(chief);
}

let placeOutsideSettings = "#/workspace";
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

// Escape returns one step. A sidebar walk skips intermediate rows, but
// opening the task of the current card returns to that card.
let escapeTo: string | null = null;
let walk: { hash: string; back: string | null } | undefined;

export function walkTo(hash: string, back: string | null = null): void {
  if (hash === location.hash) {
    if (back) escapeTo = back;
    return;
  }
  walk = { hash, back };
  visit(hash);
}

export function leftPage(from: string, to: string): void {
  const request = walk;
  walk = undefined;
  if (request?.hash === to) escapeTo = request.back;
  else if (SETTINGS.test(to)) {
    if (!SETTINGS.test(from)) escapeTo = from || "#/review";
  } else {
    escapeTo = REVIEW.test(from) && !REVIEW.test(to) && !document.querySelector("[data-review-empty]") ? from : null;
  }
}

export function goBack(): boolean {
  const to = escapeTo;
  escapeTo = null;
  if (!to || to === location.hash) return false;
  if (!goBackTo(to)) walkTo(to);
  return true;
}

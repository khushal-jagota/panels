import { address_of } from "../../../../server/shared/thing_address";
import { linkEntries } from "../linkEntries";
import type { PageMenuEntry } from "../pageHeader/contracts";
import { visit } from "../pageMove/visit";
import type { ThingKind } from "./contracts";

type OfKind = { readonly kind: ThingKind; readonly id: string };

/** Opens a thing in place. A link needs no call: give it `address_of(thing, part)`. */
export function open(thing: OfKind, part: string | null = null): void {
  visit(address_of(thing, part));
}

/** "Open in new tab" and "Copy link", for the right click on a row or a label. */
export function openEntries(thing: OfKind, part: string | null, failed: (error: Error | null) => void): PageMenuEntry[] {
  return linkEntries(address_of(thing, part), failed);
}

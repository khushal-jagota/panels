import type { ConnectedMac } from "../../../../server/shared/connections";

/** The state of one right on the Mac of an iMessage account. Every page shows it with these words. */
export const macLine = (mac: ConnectedMac): string => (mac.name ?? "Your Mac") + (mac.is_away ? ", away" : "");
/** An away Mac cannot be asked, so it is never shown as a Mac without access. */
export const lacksAccess = (mac: ConnectedMac | undefined, right: "disk" | "contacts"): boolean => !!mac?.access && !mac.is_away && !mac.access[right];
export const NO_ACCESS = { state: "No access", action: "Allow" };

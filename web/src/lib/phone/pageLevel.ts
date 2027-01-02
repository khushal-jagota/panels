import { parseShellDestination } from "../shellDestination";
import { settingsHref } from "../settings/address";
import { workspaceAddress } from "../workspaceAddress";

/** Where a page stands on a phone. A page with no parent is a root: its button opens the sidebar. */
export type PageLevel = { parent: string | null; label: string | null; file: boolean };

const ROOT: PageLevel = { parent: null, label: null, file: false };

/** `managerOf` names the Manager of a Ticket that its address does not name. */
export function pageLevel(hash: string, managerOf: (ticketId: string) => string | null): PageLevel {
  const destination = parseShellDestination(hash);
  if (destination.name === "settings") {
    if (destination.params.chosen !== "true") return ROOT;
    const { section, detail } = destination.params;
    // The tabs of Usage are one page.
    if (detail && section !== "usage") return { parent: settingsHref(section as Parameters<typeof settingsHref>[0]), label: null, file: false };
    return { parent: settingsHref(null), label: "Settings", file: false };
  }
  if (destination.name === "preview") return { parent: "#/review", label: null, file: true };
  if (destination.name === "what-has-changed") return { parent: settingsHref("devices"), label: null, file: false };
  if (destination.name === "thing" || destination.name === "docs") return { parent: workspaceAddress({ kind: "chief" }), label: null, file: false };
  const address = destination.workspace;
  if (!address) return ROOT;
  const { selection } = address;
  if (address.openFile) return { parent: workspaceAddress(selection, null, address.selectedConversationId), label: null, file: true };
  if (selection.kind !== "ticket") return ROOT;
  const manager = selection.openedFromManagerId ?? managerOf(selection.id);
  return { parent: workspaceAddress(manager ? { kind: "manager", id: manager } : { kind: "chief" }), label: null, file: false };
}

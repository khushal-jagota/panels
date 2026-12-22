import { appPreview, panelsOrigin } from "./appPreview";
import {
  previewQuery,
  targetFromPreviewQuery,
  type ViewerTarget
} from "./filePreview";

export type WorkspaceView = "tickets" | "managers";

export type ManagerPage = "conversation" | "package";

export type WorkspaceSelection =
  | { kind: "none" }
  | { kind: "chief" }
  | { kind: "ticket"; id: string; openedFromManagerId?: string }
  /** The page is the conversation, opened, or the package that the Manager drafts. */
  | { kind: "manager"; id: string; page?: ManagerPage };

export type WorkspaceAddress = {
  selection: WorkspaceSelection;
  view: WorkspaceView;
  openFile: ViewerTarget | null;
  selectedConversationId?: string | null;
};

export type WorkspaceOpening = {
  view: WorkspaceView;
  openManagerId: string | null;
  markedManagerId: string | null;
  markedTicketId: string | null;
  chiefMarked: boolean;
};

function decodeSegment(segment: string): string {
  try {
    return decodeURIComponent(segment);
  } catch {
    return segment;
  }
}

export function impliedWorkspaceView(selection: WorkspaceSelection): WorkspaceView {
  if (selection.kind === "none") return "tickets";
  if (selection.kind === "ticket" && !selection.openedFromManagerId) return "tickets";
  return "managers";
}

function parseSelection(segments: string[]): WorkspaceSelection | null {
  if (segments.length === 1) return { kind: "none" };
  if (segments[1] === "chief-of-staff" && segments.length === 2) {
    return { kind: "chief" };
  }
  if (["manager", "item"].includes(segments[1]) && segments[2]) {
    if (segments.length === 3) return { kind: "manager", id: decodeSegment(segments[2]) };
    if (segments.length === 4) {
      return {
        kind: "ticket",
        id: decodeSegment(segments[3]),
        openedFromManagerId: decodeSegment(segments[2])
      };
    }
    return null;
  }
  if (["manager", "item"].includes(segments[1])) return null;
  if (segments.length === 2) {
    return { kind: "ticket", id: decodeSegment(segments[1]) };
  }
  return null;
}

export function parseWorkspaceAddress(hash: string): WorkspaceAddress | null {
  const text = hash.replace(/^#/, "");
  const queryIndex = text.indexOf("?");
  const path = queryIndex >= 0 ? text.slice(0, queryIndex) : text;
  const query = queryIndex >= 0 ? text.slice(queryIndex + 1) : "";
  const segments = path.split("/").filter(Boolean);
  if (segments[0] !== "workspace") return null;
  const selection = parseSelection(segments);
  if (selection === null) return null;
  const params = new URLSearchParams(query);
  const page = params.get("page");
  if (selection.kind === "manager" && (page === "conversation" || page === "package")) selection.page = page;
  const asked = params.get("view");
  const view = asked === "items" ? "managers" : asked === "tickets" || asked === "managers" ? asked : null;
  let openFile: ViewerTarget | null = null;
  if (selection.kind === "ticket" || selection.kind === "chief") {
    openFile = params.get("source") === "app"
      ? appPreview(params.get("url"), panelsOrigin()) : targetFromPreviewQuery(params);
  }
  return { selection, view: view ?? impliedWorkspaceView(selection), openFile,
    ...(params.get("conversation") ? {selectedConversationId: params.get("conversation")} : {}) };
}

export function workspaceAddress(
  selection: WorkspaceSelection,
  view?: WorkspaceView,
  openFile?: ViewerTarget | null,
  selectedConversationId?: string | null
): string {
  const path = selectionPath(selection);
  const parts: string[] = [];
  if (selection.kind === "manager" && selection.page) parts.push(`page=${selection.page}`);
  if (selectedConversationId) parts.push(`conversation=${encodeURIComponent(selectedConversationId)}`);
  if (view && view !== impliedWorkspaceView(selection)) parts.push(`view=${view}`);
  if (openFile && (selection.kind === "ticket" || selection.kind === "chief")) parts.push(previewQuery(openFile));
  return parts.length === 0 ? path : `${path}?${parts.join("&")}`;
}

function selectionPath(selection: WorkspaceSelection): string {
  if (selection.kind === "none") return "#/workspace";
  if (selection.kind === "chief") return "#/workspace/chief-of-staff";
  if (selection.kind === "manager") {
    return `#/workspace/manager/${encodeURIComponent(selection.id)}`;
  }
  if (selection.openedFromManagerId) {
    return `#/workspace/manager/${encodeURIComponent(selection.openedFromManagerId)}/${encodeURIComponent(selection.id)}`;
  }
  return `#/workspace/${encodeURIComponent(selection.id)}`;
}

/**
 * A bare id naming a manager, read as a Ticket, drew 404s that were retried on every
 * reconciliation, so the address must be corrected.
 */
export function correctedWorkspaceAddress(
  address: WorkspaceAddress,
  namesAnManager: (id: string) => boolean
): string | null {
  const selection = address.selection;
  if (selection.kind !== "ticket" || selection.openedFromManagerId) return null;
  if (!namesAnManager(selection.id)) return null;
  return workspaceAddress({ kind: "manager", id: selection.id });
}

export function whatTheAddressOpens(address: WorkspaceAddress): WorkspaceOpening {
  const selection = address.selection;
  const openedFromManagerId =
    selection.kind === "ticket" ? selection.openedFromManagerId ?? null : null;
  return {
    view: address.view,
    openManagerId: selection.kind === "manager" ? selection.id : openedFromManagerId,
    markedManagerId: selection.kind === "manager" ? selection.id : null,
    markedTicketId: selection.kind === "ticket" ? selection.id : null,
    chiefMarked: selection.kind === "chief"
  };
}

import type { PreviewHolder } from "../../linkPreview/describe";
import { navigationWorkspacePresentation, type NavigationPresentation, type NavigationTicket } from "../presentation";
import { createScopedNavigationOwner, defaultViewRequest } from "./owner";

export function selectedWorkspace(holder: () => PreviewHolder | null) {
  let facts = $state.raw<{ holder: PreviewHolder; workspace: NavigationPresentation } | null>(null);
  $effect(() => {
    const selected = holder();
    if (!selected) return;
    const owner = createScopedNavigationOwner({
      request: { ...defaultViewRequest(), selected: { kind: selected.kind, id: selected.id }, windows: [] },
    });
    const unsubscribe = owner.subscribe(({ effective }) => { if (effective) facts = { holder: selected, workspace: navigationWorkspacePresentation(effective) }; });
    void owner.start().catch(() => undefined);
    return () => { unsubscribe(); owner.dispose(); };
  });
  return { get current() { return facts; } };
}

export function selectedTicket(ticketId: () => string | null) {
  const workspace = selectedWorkspace(() => {
    const id = ticketId();
    return id === null ? null : { kind: "ticket", id };
  });
  let facts = $state.raw<NavigationTicket | null>(null);
  $effect(() => {
    const found = workspace.current?.workspace.ticketsById.get(ticketId() ?? "");
    if (found) facts = found;
  });
  return { get current() { return facts; } };
}

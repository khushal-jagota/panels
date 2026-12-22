import { navigationWorkspacePresentation, type NavigationTicket } from "../presentation";
import { createScopedNavigationOwner, defaultViewRequest } from "./owner";

export function selectedTicket(ticketId: () => string | null) {
  let facts = $state.raw<NavigationTicket | null>(null);
  $effect(() => {
    const id = ticketId();
    if (!id) return;
    const owner = createScopedNavigationOwner({
      request: { ...defaultViewRequest(), selected: { kind: "ticket", id }, windows: [] },
    });
    const unsubscribe = owner.subscribe(({ effective }) => {
      const found = effective && navigationWorkspacePresentation(effective).tickets.find((ticket) => ticket.id === id);
      if (found) facts = found;
    });
    void owner.start().catch(() => undefined);
    return () => { unsubscribe(); owner.dispose(); };
  });
  return { get current() { return facts; } };
}

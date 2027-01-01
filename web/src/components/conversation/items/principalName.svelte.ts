/** What a message between agents calls the other agent: a Ticket by its title, a Manager by
 *  its title, The Boss by role. "Message received · from <name>" and "Message sent · to
 *  <name>" both read it here, so the two directions always name an agent the same way.
 *
 *  A title is read, so the name follows a rename. Until it arrives, or when it cannot be read
 *  (a deleted Ticket), the name comes from the label Regular Staff wrote on the message. */
import { CHIEF_LABEL } from "../../../../../server/shared/identity";
import { senderOnScreen } from "../../../lib/senderOnScreen";
import { createQuery } from "../../../lib/createQuery";
import { queries } from "../../../lib/queryCatalogue";
import type { ViewPrincipal } from "../../../lib/conversation/view/contracts";

export function nameFromSenderLabel(label: string): string {
  const quoted = /^(?:Worker on|Manager) "(.+)" \((?:ticket|manager) [^)]+\)/.exec(label.trim());
  return quoted?.[1] ?? senderOnScreen(label.trim());
}

export function sentByRegularStaff(sender: ViewPrincipal | null | undefined, senderLabel: string): boolean {
  if (sender?.kind === "system") return true;
  return (sender === null || sender === undefined) && /^Panels\b/.test(senderLabel.trim());
}

export function principalName(
  principal: () => ViewPrincipal | null | undefined,
  senderLabel: () => string = () => ""
): { readonly current: string } {
  const ticketId = $derived(principal()?.kind === "ticket" ? principal()!.id : null);
  const managerId = $derived(principal()?.kind === "manager" ? principal()!.id : null);
  const ticket = createQuery(() => ({ ...queries.ticketTitle(ticketId ?? ""), enabled: ticketId !== null, retry: false }));
  const manager = createQuery(() => ({ ...queries.managerTitle(managerId ?? ""), enabled: managerId !== null, retry: false }));
  const current = $derived.by(() => {
    const who = principal();
    if (who?.kind === "owner") return "You";
    if (who?.kind === "chief") return CHIEF_LABEL;
    const title = who?.kind === "ticket" ? ticket.data?.title : who?.kind === "manager" ? manager.data?.title : undefined;
    if (title?.trim()) return title.trim();
    const fromLabel = nameFromSenderLabel(senderLabel());
    if (fromLabel) return fromLabel;
    if (who?.kind === "ticket") return `Task ${who.id}`;
    if (who?.kind === "manager") return `Manager ${who.id}`;
    return who?.id ?? "another Manager or task";
  });
  // The name always follows "by", "from" or "to".
  return { get current() { return current === "You" ? "you" : current; } };
}

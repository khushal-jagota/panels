import { createQuery } from "@tanstack/svelte-query";
import type { PreviewHolder } from "../../linkPreview/describe";
import { headlineFor, headlinesQuery } from "../../pageKit/headlines";
import { refreshAtBoundary } from "../../pageKit/presentation";
import { queries } from "../../queryCatalogue";
import { workspaceListRecap } from "../../workspaceRail";
import type { NavigationPresentation } from "../presentation";
import { selectedRecap } from "./recap.svelte";

/** What the preview of a Ticket, a Manager or The Boss shows (WorkspaceRailHover.svelte). The
 *  sidebar's rows and written links both read it here, so the two previews cannot differ. */
export function holderPreview(source: () => { holder: PreviewHolder | null; visible: boolean; workspace: NavigationPresentation | null }) {
  // The Boss's recap is dedicated content outside navigation records.
  const chiefSettings = createQuery(() => queries.chiefSettings());
  const headlines = createQuery(() => headlinesQuery());
  $effect(() => { if (headlines.data) return refreshAtBoundary(headlines.data.next_refresh_at, () => void headlines.refetch()); });

  const holder = $derived(source().holder);
  const workspace = $derived(source().workspace);
  const ticket = $derived(holder?.kind === "ticket" ? workspace?.ticketsById.get(holder.id) ?? null : null);
  const manager = $derived(holder?.kind === "manager" ? workspace?.managersById.get(holder.id) ?? null : null);
  const chief = $derived(holder?.kind === "chief" ? workspace?.chief ?? null : null);
  const recap = selectedRecap(() => (ticket ?? manager)?.recap_reference, () => source().visible);
  const worker = $derived(ticket && recap.body !== undefined ? { ...ticket, recap: recap.body } : ticket);
  const headline = $derived(!holder || holder.kind === "ticket" ? null : headlineFor(headlines.data?.headlines, { kind: holder.kind, id: holder.id }));

  return {
    get worker() { return worker; },
    get title() { return worker?.title ?? manager?.title ?? chief?.label; },
    get recap() { return workspaceListRecap(chief ? chiefSettings.data?.recap : recap.body ?? manager?.recap); },
    get recapUpdatedAt() { return chief ? chiefSettings.data?.recap_updated_at : manager?.recap_updated_at; },
    get signal() { return (chief ?? manager)?.conversation_signal; },
    get conversationId() { return (chief ?? manager)?.conversation_id; },
    get headline() { return headline; },
    // Every agent the preview can show keeps a recap, so every one of them can be asked.
    get recapTarget() { return ticket || manager || chief ? holder : null; },
  };
}

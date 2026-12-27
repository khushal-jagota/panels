<script lang="ts">
  import { type MenuPoint } from "../lib/contextMenu";
  /**
   * Keep the card's controls mounted for the move dialog and for an action's outcome after the
   * menu closes.
   */
  import { createQuery } from "@tanstack/svelte-query";
  import { queries } from "../lib/queryCatalogue";
  import { isBrokenTicket } from "../lib/ticketIntegrity";
  import type { NavigationReviewClaimsItem, NavigationReviewItem } from "../lib/navigation/contracts";
  import type { PageMenuEntry } from "../lib/pageHeader/contracts";
  import TicketLifecycleControls from "./TicketLifecycleControls.svelte";
  import HolderActions from "./pageHeader/HolderActions.svelte";
  import PageActionsMenu from "./pageHeader/PageActionsMenu.svelte";

  let { item, lead, error = $bindable(null), cleanupNote = $bindable(null) }: {
    item: Exclude<NavigationReviewItem, NavigationReviewClaimsItem>;
    lead: PageMenuEntry[];
    error?: unknown;
    cleanupNote?: string | null;
  } = $props();

  let menuState = $state<boolean | MenuPoint>(false);
  const kind = $derived(item.review_item_type === "ticket" ? "ticket" : item.owner_kind);
  const id = $derived(item.review_item_type === "ticket" ? item.ticket_id : item.owner_id);
  // A proposal's card already reads its Ticket.
  const ticket = createQuery(() => ({ ...queries.workspaceTicket(id),
    enabled: menuState && kind === "ticket" && !(item.review_item_type === "ticket" && item.proposal) }));

  const manager = createQuery(() => ({ ...queries.managerWorkspaceContent(id), enabled: menuState && kind === "manager" }));
  const chief = createQuery(() => ({ ...queries.chiefSettings(), enabled: menuState && kind === "chief" }));
  const unavailable = $derived(kind === "ticket" ? ticket.isError || isBrokenTicket(ticket.data)
    : kind === "manager" ? manager.isError : chief.isError);

  // The dialog also reads machines and moves. Mount it only after the first press.
  let requested = $state(false);
  $effect(() => { if (menuState) requested = true; });
</script>

{#if requested && kind === "ticket" && ticket.data && !isBrokenTicket(ticket.data)}
  {@const detail = ticket.data}
  <TicketLifecycleControls ticket={detail} terminal={detail.workflow.stages.some(stage => stage.id === detail.stage && stage.is_terminal)}
    machineId={detail.machine_id} locale={detail.locale} {lead} bind:menuState bind:cleanupNote bind:error />
{:else if requested && kind === "manager" && manager.data}
  <HolderActions owner={{ kind: "manager", id }} machineId={manager.data.machine_id} {lead} bind:menuState bind:error />
{:else if requested && kind === "chief" && chief.data}
  <HolderActions owner={{ kind: "chief" }} machineId={chief.data.machine_id} {lead} bind:menuState bind:error />
{:else}
  <PageActionsMenu bind:menuState groups={[lead, [{
    id: "status", label: unavailable ? "Actions unavailable" : "Loading actions…", disabled: true, run: () => {}
  }]]} />
{/if}

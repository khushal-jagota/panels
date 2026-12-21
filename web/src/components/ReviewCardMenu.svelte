<script lang="ts">
  import { type MenuPoint } from "../lib/contextMenu";
  /** A Review card has one owner even if the Ticket holds several parts. Read the
   * page details only on demand. Keep its controls mounted for the move dialog
   * and the outcome of an action after the menu closes. */
  import { createQuery } from "@tanstack/svelte-query";
  import { queries } from "../lib/queryCatalogue";
  import { isBrokenTicket } from "../lib/ticketIntegrity";
  import type { NavigationReviewItem } from "../lib/navigation/contracts";
  import type { PageMenuEntry } from "../lib/pageHeader/contracts";
  import TicketLifecycleControls from "./TicketLifecycleControls.svelte";
  import HolderActions from "./pageHeader/HolderActions.svelte";
  import PageActionsMenu from "./pageHeader/PageActionsMenu.svelte";

  let { item, lead, error = $bindable(null), cleanupNote = $bindable(null) }: {
    item: NavigationReviewItem;
    lead: PageMenuEntry[];
    error?: unknown;
    cleanupNote?: string | null;
  } = $props();

  let menuState = $state<boolean | MenuPoint>(false);
  const kind = $derived(item.review_item_type === "ticket" ? "ticket" : item.owner_kind);
  const id = $derived(item.review_item_type === "ticket" ? item.ticket_id : item.owner_id);
  // A proposal already owns a live workspace read. Share it without another fetch.
  const ticket = createQuery(() => item.review_item_type === "ticket" && item.proposal
    ? { ...queries.reviewProposal(item.proposal), enabled: false }
    : { ...queries.workspaceTicket(id), enabled: menuState && kind === "ticket" });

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

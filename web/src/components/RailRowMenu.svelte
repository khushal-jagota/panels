<script lang="ts" module>
  export type RailRowMenuTarget =
    | { kind: "ticket"; id: string; href: string; terminal: boolean; machineId?: string; locale?: import("../lib/ticketMachines").TicketLocale }
    | { kind: "manager"; id: string; href: string; settled: boolean }
    | { kind: "chief"; href: string };
</script>

<script lang="ts">
  /* The menu stays mounted after it closes, so a machine move it started keeps its dialog and the
   * action's outcome stays shown. */
  import { isAppProtocol } from "../../../server/shared/appAddress";
  import { createQuery } from "@tanstack/svelte-query";
  import { queries } from "../lib/queryCatalogue";
  import { copyToClipboard } from "../lib/clipboard";
  import { regularStaffOrigin } from "../lib/appPreview";
  import type { PageMenuEntry } from "../lib/pageHeader/contracts";
  import TicketLifecycleControls from "./TicketLifecycleControls.svelte";
  import HolderActions from "./pageHeader/HolderActions.svelte";
  import ErrorLine from "./ErrorLine.svelte";

  let { target, at, onclose }: {
    target: RailRowMenuTarget;
    at: { x: number; y: number } | null;
    onclose: (returnFocus: boolean) => void;
  } = $props();

  let error = $state<unknown>(null);
  let note = $state<string | null>(null);

  const ticket = createQuery(() => ({ ...queries.workspaceTicket(target.kind === "ticket" ? target.id : ""), enabled: target.kind === "ticket" }));
  const manager = createQuery(() => ({ ...queries.managerWorkspaceContent(target.kind === "manager" ? target.id : ""), enabled: target.kind === "manager" }));
  const chief = createQuery(() => ({ ...queries.chiefSettings(), enabled: target.kind === "chief" }));
  const readError = $derived(ticket.error ?? manager.error ?? chief.error);
  $effect(() => { if (readError) onclose(false); });

  async function copyLink(href: string): Promise<void> {
    error = null;
    if (!await copyToClipboard(new URL(href, `${regularStaffOrigin()}/`).href)) {
      error = new Error("The link could not be copied.");
    }
  }
  const lead = $derived<PageMenuEntry[]>([
    ...(isAppProtocol(location.protocol) ? [] : [{ id: "open-new-tab", label: "Open in new tab", run: () => void window.open(target.href, "_blank", "noopener") }]),
    { id: "copy-link", label: "Copy link", run: () => void copyLink(target.href) }
  ]);
</script>

<div class="rail-row-menu-actions">
{#if target.kind === "ticket" && ticket.data}
  <TicketLifecycleControls ticket={ticket.data} terminal={target.terminal} machineId={target.machineId} locale={target.locale}
    bind:cleanupNote={note} bind:error {at} {onclose} {lead} />
{:else if target.kind === "manager" && manager.data}
  <HolderActions owner={{ kind: "manager", id: target.id }} machineId={manager.data.machine_id} settled={target.settled} bind:error {at} {onclose} {lead} />
{:else if target.kind === "chief" && chief.data}
  <HolderActions owner={{ kind: "chief" }} machineId={chief.data.machine_id} bind:error {at} {onclose} {lead} />
{/if}
</div>
{#if error ?? readError}<ErrorLine error={error ?? readError} />{:else if note}<p class="rail-row-menu-note" role="status">{note}</p>{/if}

<style>
  .rail-row-menu-actions { position:absolute; width:0; height:0; overflow:hidden; }
  .rail-row-menu-note { margin:var(--space-2) var(--rail-pad, 12px); color:var(--tone-tertiary); font-size:var(--type-small); }
</style>

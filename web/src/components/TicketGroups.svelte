<script lang="ts">
  /* Khushal chose one list, ordered by the mark that each row shows, with no headings. */
  import { onDestroy } from "svelte";
  import { slide } from "svelte/transition";
  import { timingProgress } from "../lib/motion/timings";
  import { shownRailFocus, focusVisibleGroups, focusSlideMs } from "../lib/railFocus.svelte";
  import { createRailPreviewInput, opensInPlace, spaceOpensRow } from "../lib/workspaceRailInteraction";
  import type { WorkItemTicketFacts } from "../lib/workItemPresentation";
  import WorkerRow from "./WorkerRow.svelte";

  type Group = { key: string; cards: WorkItemTicketFacts[] };
  let { groups, selectedTicketId = null, ticketHref, onTicket = undefined, onWorkerHover, onLeave }: {
    groups: Group[];
    selectedTicketId?: string | null;
    ticketHref: (id: string) => string;
    onTicket?: (id: string) => void;
    onWorkerHover?: (target: HTMLElement, ticket: WorkItemTicketFacts, immediate?: boolean) => void;
    onLeave: () => void;
  } = $props();

  // Hidden rails have no measurable height, and Svelte's slide reads "auto" as NaN there.
  function rowSlide(node: HTMLElement) {
    const duration = focusSlideMs();
    if (!duration || !node.getClientRects().length || !Number.isFinite(parseFloat(getComputedStyle(node).height))) return { duration: 0 };
    return slide(node, { duration, easing: timingProgress("move").easing });
  }
  const inputs = new Map<string, ReturnType<typeof createRailPreviewInput>>();
  function input(ticket: WorkItemTicketFacts) {
    let controller = inputs.get(ticket.id);
    if (!controller) {
      controller = createRailPreviewInput((target, immediate) => {
        const fresh = groups.flatMap((group) => group.cards).find((row) => row.id === ticket.id);
        if (fresh) onWorkerHover?.(target, fresh, immediate);
      }, () => onLeave());
      inputs.set(ticket.id, controller);
    }
    return controller;
  }
  $effect(() => {
    const present = new Set(groups.flatMap((group) => group.cards.map((ticket) => ticket.id)));
    for (const [key, controller] of inputs) if (!present.has(key)) { controller.dispose(); inputs.delete(key); }
  });
  onDestroy(() => { for (const controller of inputs.values()) controller.dispose(); });
</script>

{#each focusVisibleGroups(groups, shownRailFocus()) as group (group.key)}
  <div class="bucket" data-bucket-key={group.key}>
    {#each group.cards as ticket (ticket.id)}
      <div class="workspace-ticket-bucket" transition:rowSlide|global>
        <WorkerRow {ticket} class="worker-row" active={ticket.id === selectedTicketId}
          data-has-preview data-ticket-id={ticket.id} data-terminal={ticket.terminal} data-machine-id={ticket.machine_id} data-locale={ticket.locale}
          data-ticket-group={ticket.group} data-unread={ticket.conversation_signal?.message_for_owner === true} data-ticket-stage={ticket.stage} data-ticket-status={ticket.ticket_status} aria-current={ticket.id === selectedTicketId ? "page" : undefined} data-rail-motion={`row:${ticket.id}`}
          href={ticketHref(ticket.id)} draggable="false" onkeydown={spaceOpensRow}
          onclick={(event: MouseEvent) => { if (!opensInPlace(event)) return; event.preventDefault(); if (input(ticket).click(event)) onTicket?.(ticket.id); }}
          onpointerenter={(event: PointerEvent) => { event.stopPropagation(); input(ticket).pointerEnter(event); }} onpointerleave={(event: PointerEvent) => input(ticket).leave(event)} onpointerdown={(event: PointerEvent) => input(ticket).down(event)} onpointermove={(event: PointerEvent) => input(ticket).move(event)} onpointerup={() => input(ticket).end()} onpointercancel={() => input(ticket).cancel()} onfocus={(event: FocusEvent) => input(ticket).focus(event)} onblur={(event: FocusEvent) => input(ticket).leave(event)} />
      </div>
    {/each}
  </div>
{/each}
<style>
  .bucket :global(.worker-row) { position:relative; z-index:1; }
  .bucket :global(.worker-row) { -webkit-touch-callout:none; }
</style>

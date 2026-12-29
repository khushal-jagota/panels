<script lang="ts">
  import { linkLabels } from "../lib/markdownLinks";
  import { onDestroy, untrack } from "svelte";
  import { firstTicketsView, releasePageAhead } from "../lib/pageReads";
  import PageIcon from "./pageKit/PageIcon.svelte";
  import { fold } from "../lib/motion/fold";
  import TicketMark from "./TicketMark.svelte";
  import RailMark from "./RailMark.svelte";
  import { groupMark } from "../lib/railMark";
  import { createQuery } from "@tanstack/svelte-query";
  import { queries } from "../lib/queryCatalogue";
  import { seamColourOf } from "../lib/avatars/avatars.svelte";
  import { colourStep } from "../lib/stage/seams";
  import { getPageWorkerPreview } from "../lib/navigation/views/holderPreview.svelte";
  import { navigationApplication } from "../lib/navigation/application.svelte";
  import { LIST_WINDOW_ROWS, TICKETS_CARD_ACTIVE_GROUPS, ticketsCardGroupOpen, ticketsCardGroups, ticketsCardWindow, type TicketsCardGroup } from "../lib/ticketsCard";
  import { workItemTicketOrder, type WorkItemTicketFacts } from "../lib/workItemPresentation";
  import { workspaceAddress } from "../lib/workspaceAddress";
  import type { ManagerPrincipal } from "../lib/types";
  import type { ViewWindow } from "../lib/navigation/contracts";
  import { navigationWindow } from "../lib/navigation/presentation";
  import { choicesOn } from "../lib/keptPage.svelte";
  import { groupsLeft, seeUserGroups } from "../lib/groupsLeft";
  import LongList from "./LongList.svelte";
  let { principal }: { principal: ManagerPrincipal } = $props();
  /** `--cv-s6`, the height of a row in a long group. */
  const TICKET_ROW_HEIGHT = 32;
  type Group = TicketsCardGroup<WorkItemTicketFacts, ViewWindow>;

  const pageWorkerPreview = getPageWorkerPreview();
  const navigation = navigationApplication();
  // Start with the rows read during hover. Keep them until the live request includes this page.
  const initial = untrack(() => navigation && firstTicketsView(navigation, principal));
  let effective = $state.raw(initial ?? untrack(() => navigation?.selectors.effective));
  $effect(() => {
    const view = navigation?.selectors.effective;
    if (view && (!initial || effective !== initial || navigationWindow(navigation?.presentationFor(view), "children", principal, "done"))) effective = view;
  });
  let shared = $derived(effective && navigation ? navigation.presentationFor(effective) : undefined);
  let chief = $derived(principal.kind === "chief");
  const avatars = createQuery(() => queries.avatars());
  const colour = $derived(seamColourOf(chief ? null : principal.id, avatars.data));
  let scope = $derived(`${principal.kind}:${principal.id}`);
  let owner = $derived({ kind: chief ? "chief" as const : "manager" as const, id: principal.id });
  const staffWorking = $derived(shared?.workingTickets?.some(ticket =>
    ticket.parent_kind === owner.kind && ticket.parent_id === owner.id && ticket.group === "agent") ?? false);
  const page = untrack(() => choicesOn(chief ? "chief" : scope));
  let opened = $state.raw(untrack(() => groupsLeft(shared, owner)));
  let starts = $state<Record<string, number>>({ ...page.get("group-starts") as Record<string, number> | undefined });
  /** Where each long group is scrolled to. */
  const tops: Record<string, number> = { ...page.get("group-tops") as Record<string, number> | undefined };
  $effect(() => { page.set("groups", opened); page.set("group-starts", { ...starts }); page.set("group-tops", tops); });
  const isOpen = (key: string) => ticketsCardGroupOpen(key, opened);
  let closing = $state<Record<string, boolean>>({});
  const isShown = (key: string) => isOpen(key) || closing[key] === true;
  function toggle(key: string, open: boolean): void {
    if (open) closing[key] = true;
    opened = { ...opened, [key]: !open };
  }

  let backlogWindow = $derived(navigationWindow(shared, "children", owner, "backlogged"));
  let doneWindow = $derived(navigationWindow(shared, "children", owner, "done"));
  let groupWindows = $derived(TICKETS_CARD_ACTIVE_GROUPS.map(({ key }) => ({ key, window: navigationWindow(shared, "children", owner, "active", key) })));
  const windowRows = (window: ViewWindow | undefined) => window?.members.flatMap(({ id }) => { const row = shared?.ticketsById.get(id); return row ? [row] : []; }) ?? [];
  // A count arrives before its rows: a window asks for rows only once it knows it has some.
  const answered = (window: ViewWindow | undefined) => window !== undefined && (window.total === 0 || window.request.limit > 0);
  const isLong = (window: ViewWindow | undefined) => (window?.total ?? 0) > LIST_WINDOW_ROWS;
  // A group that only waits for the row of a new Worker is not in part. Its shape must not change for that moment.
  const isInPart = (window: ViewWindow | undefined) => window !== undefined && answered(window) && window.members.length < window.total
    && (window.first_position > 0 || window.members.length < window.request.limit || navigation?.owner.isCut(window.request) === true);
  /** One row less than the server gives, so a half row at the top leaves no gap at the bottom. */
  const areaHeight = $derived((Math.min(LIST_WINDOW_ROWS, ...[...groupWindows.map(({ window }) => window), backlogWindow, doneWindow]
    .flatMap((window) => window && navigation?.owner.isCut(window.request) ? [window.request.limit] : [])) - 1) * TICKET_ROW_HEIGHT);
  const scrolls = (window: ViewWindow | undefined) => isLong(window) || isInPart(window);
  // A group that scrolls shows a part of the server's order, so it keeps that order.
  const folder = (window: ViewWindow | undefined) => ({ tickets: window?.request.child_filter === "done" || scrolls(window) ? windowRows(window) : windowRows(window).sort(workItemTicketOrder), total: window?.total ?? 0, window });
  let groups = $derived(ticketsCardGroups<WorkItemTicketFacts, ViewWindow>(
    groupWindows.map(({ key, window }) => ({ key, ...folder(window) })), folder(backlogWindow), folder(doneWindow)));
  let countsKnown = $derived(backlogWindow !== undefined && doneWindow !== undefined
    && groupWindows.every(({ window }) => window !== undefined));
  // A group that empties and fills again is new, so an earlier choice ends with it.
  $effect(() => {
    if (!countsKnown) return;
    seeUserGroups(shared, owner);
    const present = Object.entries(opened).filter(([key]) => groups.some((group) => group.key === key));
    if (present.length < Object.keys(opened).length) opened = Object.fromEntries(present);
  });
  let settled = $state(false);
  $effect.pre(() => {
    if (!settled && countsKnown && groups.every((group) => !isOpen(group.key) || answered(group.window))) settled = true;
  });
  const demand = `children:${crypto.randomUUID()}`;
  let requests = $derived(new Map<string, ReturnType<typeof ticketsCardWindow>>([
    ...groupWindows.map(({ key, window }) => [key, ticketsCardWindow(owner, key, window?.total ?? 0, isShown(key), starts[key])] as const),
    ["backlog", ticketsCardWindow(owner, "backlog", backlogWindow?.total ?? 0, isShown("backlog"), starts.backlog)] as const,
    ["done", ticketsCardWindow(owner, "done", doneWindow?.total ?? 0, isShown("done"), starts.done)] as const,
  ]));
  $effect(() => { navigation?.owner.setDemand(demand, { windows: [...requests.values()] }); });
  // When the whole group fits again, it starts at its first row.
  const given: Record<string, number> = {};
  $effect(() => {
    for (const { key, window } of groups) {
      const limit = window?.request.limit ?? 0;
      if (window && limit > (given[key] ?? limit) && limit >= window.total) starts[key] = 0;
      given[key] = limit;
    }
  });
  // The card now asks for its own windows, so the ones read ahead for its page can go.
  $effect(() => { releasePageAhead(navigation); });
  onDestroy(() => navigation?.owner.setDemand(demand, undefined));

  const ticketHref = (ticket: WorkItemTicketFacts) => workspaceAddress(principal.kind === "manager"
    ? { kind: "ticket", id: ticket.id, openedFromManagerId: principal.id } : { kind: "ticket", id: ticket.id });
  const groupLoading = (group: Group, open: boolean) => open && !answered(group.window);
  const SKELETON_WIDTHS = ["58%", "44%", "66%", "51%"];

  function ask(group: Group, start: number): void {
    starts[group.key] = start;
    navigation?.owner.prioritizeWindow(requests.get(group.key));
  }
</script>

{#snippet ticketRow(ticket: WorkItemTicketFacts)}
  <a use:pageWorkerPreview={ticket.id} class="page-line ticket" href={ticketHref(ticket)} data-ticket-id={ticket.id}
    data-terminal={ticket.terminal} data-machine-id={ticket.machine_id} data-locale={ticket.locale}
    data-unread={ticket.conversation_signal?.message_for_owner === true}>
    <span class="page-name">{linkLabels(ticket.title)}</span>
    <span class="page-slot"><TicketMark {ticket} /></span>
  </a>
{/snippet}

<div class="page-list manager-children" data-manager-children={scope}
  style:--rail-mark-yours={colour ? colourStep(colour, "fill") : null}
  style:--rail-mark-yours-lit={colour ? colourStep(colour, "light") : null}>
    {#if !settled}
      <div class="skeleton" role="status" aria-busy="true" aria-label="Loading tasks" data-tickets-loading>
        {#each [38, 30, 46] as width}<div class="skeleton-head"><span class="skeleton-line" style:width={`${width}%`}></span></div>{/each}
      </div>
    {:else if groups.length === 0}
      <div class="manager-workspace-empty">No tasks</div>
    {:else}
      {#each groups as group (group.key)}
        {@const open = isOpen(group.key)}
        <div class="list-card" class:open data-workspace-group={group.key}>
          <button type="button" class="page-line page-heading group-head disclosure-row" aria-expanded={open} aria-controls={`tickets-${scope}-${group.key}`} onclick={() => toggle(group.key, open)}>
            <span class="page-slot">{#if group.key === "backlog"}<PageIcon name="box" />{:else if group.key === "done"}<PageIcon name="check" />{:else}<RailMark kind={groupMark(group.key)} turning={group.key === "agent" && staffWorking} />{/if}</span>
            <span class="page-name">{group.label}</span>
            <span class="page-meta" data-group-count>{group.total}</span>
          </button>
          <div class="page-fold" class:open inert={!open} id={`tickets-${scope}-${group.key}`} use:fold={{ open, onclosed: () => { closing[group.key] = false; starts[group.key] = 0; tops[group.key] = 0; } }}>
            {#if scrolls(group.window) && isShown(group.key)}
              <LongList class="group-body group-area" style={`--given-rows:${areaHeight}px`} aria-label={group.label} role="group" rows={group.tickets} first={group.window?.first_position ?? 0} total={group.total}
                limit={LIST_WINDOW_ROWS} answered={group.window?.request.start ?? 0} rowHeight={TICKET_ROW_HEIGHT} failed={navigation?.selectors.unavailable}
                key={(ticket) => ticket.id} row={ticketRow} ask={(start) => ask(group, start)} top={tops[group.key]} onmoved={(top) => { tops[group.key] = top; }} onretry={() => navigation?.retry()} />
            {:else}
              <div class="group-body">
                {#if groupLoading(group, open)}
                  <div class="skeleton" aria-busy="true">
                    {#each { length: requests.get(group.key)?.limit ?? 0 } as _, index}<div class="page-line ticket skeleton-ticket"><span class="skeleton-line" style:width={SKELETON_WIDTHS[index % SKELETON_WIDTHS.length]}></span></div>{/each}
                  </div>
                {:else}
                  {#each group.tickets as ticket (ticket.id)}{@render ticketRow(ticket)}{/each}
                {/if}
              </div>
            {/if}
          </div>
        </div>
      {/each}
    {/if}
</div>

<style>
  :global(.manager-workers:has([data-tickets-loading]) ~ :is(.manager-content, .manager-bands)) { visibility:hidden; }
  .page-fold.open:has(:global(.rail-mark:hover)) { overflow:visible; }
  .list-card + .list-card { margin-top:var(--cv-s2); }
  .page-line.group-head { font:var(--cv-weight-label) var(--cv-type-meta)/var(--cv-leading-meta) var(--cv-font); color:var(--cv-t2); }
  .page-meta { min-width:var(--cv-mark-slot); text-align:center; }
  .group-body { padding-block:var(--section-pad); }
  .page-line.ticket {
    --row-pad:calc((var(--cv-s6) - var(--cv-leading-ui)) / 2);
    min-height:0; padding:var(--row-pad) var(--list-pad) var(--row-pad) var(--list-inset);
    border-radius:var(--cv-r-md);
  }
  @supports (text-box:trim-both cap alphabetic) {
    .page-line.ticket { --row-pad:calc((var(--cv-s6) - 1cap) / 2); }
  }
  .ticket:first-child { margin-top:calc(-1 * var(--row-pad)); }
  .ticket:last-child { margin-bottom:calc(-1 * var(--row-pad)); }
  .manager-children :global(.group-area) { max-height:min(60dvh, 640px, var(--given-rows)); padding-block:var(--space-1); }
  .manager-children :global(.long-list-row > .page-line.ticket) { height:100%; margin-block:0; }
  .manager-workspace-empty { padding:var(--space-1) var(--space-3) var(--space-2); color:var(--tone-tertiary); font-size:var(--type-small); line-height:20px; }
  .skeleton { -webkit-mask-image:linear-gradient(to bottom,#000 40%,transparent 96%); mask-image:linear-gradient(to bottom,#000 40%,transparent 96%);
    animation:skeleton-in calc(var(--skeleton-fade) * .6) var(--timing-ease) var(--skeleton-delay) both; }
  @media (prefers-reduced-motion:reduce) { .skeleton { animation:none; } }
  .skeleton-head { display:flex; align-items:center; height:28px; padding:0 var(--space-3); }
  .page-line.skeleton-ticket { height:var(--cv-s6); padding-block:0; cursor:default; }
  .skeleton-line { display:block; height:9px; border-radius:var(--radius-sm); background:var(--skeleton-line); }
  @media (prefers-reduced-motion: reduce) { .group-head { transition:none; } }
</style>

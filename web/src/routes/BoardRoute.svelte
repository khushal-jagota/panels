<script lang="ts">
  import { visit } from "../lib/pageMove/visit";
  import { CHIEF_LABEL } from "../../../server/shared/identity.ts";
  import { linkLabels } from "../lib/markdownLinks";
  import { COMPACT_LAYOUT_MEDIA_QUERY } from "../lib/compactLayout";
  import { startPhoneFrame } from "../lib/phone/frame";
  import { chooseInSidebar, closeSidebar, goOut, knowTicketManagers, phonePageLevel, phonePlace, replaceAddress } from "../lib/pageMove/travel.svelte";
  import { phoneTopButton } from "../lib/phone/topButton.svelte";
  import PhoneTopButton from "../components/phone/PhoneTopButton.svelte";
  import { registerEscapeCloser } from "../lib/keyboard/layer.svelte";
  import { managerReorder } from "../lib/managerReorder.svelte";
  import { workspaceRailWash } from "../lib/workspaceRailWash";
  import { viewWindow } from "../lib/navigation/views/owner";
  import { createLongList, holdTopRow } from "../lib/longList/longList";
  import { LIST_WINDOW_ROWS } from "../lib/ticketsCard";
  import LongList from "../components/LongList.svelte";
  import LongListGap from "../components/LongListGap.svelte";
  import { titleWhenCut } from "../lib/titleWhenCut";
  import type { ViewWindowRequest } from "../lib/navigation/contracts";
  import type { PreviewHolder } from "../lib/linkPreview/describe";
  import { holderPreview, setPageWorkerPreview } from "../lib/navigation/views/holderPreview.svelte";
  import ErrorLine from "../components/ErrorLine.svelte";
  import { untrack, tick, onDestroy } from "svelte";
  import { navigationApplication } from "../lib/navigation/application.svelte";
  import { navigationWindow, type NavigationPresentation } from "../lib/navigation/presentation";
  import { stabilizeWorkspaceRail } from "../lib/workspaceRail";
  import type { NavigationPublication } from "../lib/navigation/publication";
  import { createRailMotionController, type WorkspaceRailPresentation } from "../lib/workspaceRailMotion";
  import { onMount } from "svelte";
  import { createQuery } from "@tanstack/svelte-query";
  import { queries } from "../lib/queryCatalogue";
  import { mutateJson } from "../lib/mutate";
  import { buildWorkspaceRail, firstRailRows, type WorkspaceRailItem } from "../lib/workspaceRail";
  import { RAIL_HOVER_ENTER_MS, RAIL_MIN_WIDTH, RAIL_MAX_WIDTH, RAIL_DEFAULT_WIDTH, clampRailWidth, readRailWidth, saveRailWidth, railWidthForKey, createRailHoverController, listenForUserScroll, opensInPlace, spaceOpensRow } from "../lib/workspaceRailInteraction";
  import { correctedWorkspaceAddress, parseWorkspaceAddress, whatTheAddressOpens, workspaceAddress, type WorkspaceAddress } from "../lib/workspaceAddress";
  import type { ViewerTarget } from "../lib/filePreview";
  import type { WorkItemTicketFacts } from "../lib/workItemPresentation";
  import ConversationSignalMark from "../components/ConversationSignalMark.svelte";
  import ChiefConversation from "../components/ChiefConversation.svelte";
  import ResourceState from "../components/ResourceState.svelte";
  import LazyRegion from "../components/LazyRegion.svelte";
  import { pageOf, readPage, warmManagerPage, releasePageAhead, ticketView, managerView } from "../lib/pageReads";
  import WorkspaceRailCard from "../components/WorkspaceRailCard.svelte";
  import ManagerRetirementDialog, { provideManagerDeletion } from "../components/ManagerRetirementDialog.svelte";
  import { archiveFailures, forgetArchived, leavingManagers } from "../lib/managers/archive.svelte";
  import TicketDeletionDialog, { provideTicketDeletion } from "../components/TicketDeletionDialog.svelte";
  import RailRowMenu, { type RailRowMenuTarget } from "../components/RailRowMenu.svelte";
  import WorkspaceRailHover from "../components/WorkspaceRailHover.svelte";
  import StageTopLine from "../components/stage/StageTopLine.svelte";
  import StageTopCard from "../components/stage/StageTopCard.svelte";
  import StageBottomCard from "../components/stage/StageBottomCard.svelte";
  import StageSeams from "../components/stage/StageSeams.svelte";
  import { workingCrews } from "../lib/crew/workingCrews.svelte";
  import type { CardAnchor } from "../lib/linkPreview/place";
  import { shownRailFocus } from "../lib/railFocus.svelte";
  import { seamColourOf } from "../lib/avatars/avatars.svelte";
  import { stagePackageColour, stageSidebar, stageSidebarPull, wideLayout, type StageDrawer } from "../lib/stage/frame.svelte";
  import type { SettingsSection } from "../lib/settings/address";
  import { layoutChangesJump } from "../lib/pageMove/artifactViewer.svelte";
  import { createSidebarMotion } from "../lib/stage/sidebarMotion";
  import { sidebarFeel } from "../lib/stage/sidebarFeel.svelte";
  import SidebarFeelSwitch from "../components/stage/SidebarFeelSwitch.svelte";
  import { userGroupsSinceLeft } from "../lib/groupsLeft";
  import { startPageReturns } from "../lib/pageMove/pageSwipe";
  import { takeFromReview } from "../lib/review/ownActs";
  import { reviewCopyStands } from "../lib/review/returnPlace";
  import FeltAvatar from "../components/avatars/FeltAvatar.svelte";

  import type { Snippet } from "svelte";
  let { address, place, externalPane, railStatus, reviewCount, unreachable = false, onReview = false, selectReview, settingsSection = null }: {
    address: WorkspaceAddress;
    place: string;
    externalPane?: Snippet;
    railStatus?: Snippet;
    reviewCount: number;
    unreachable?: boolean;
    onReview?: boolean;
    selectReview: (event: MouseEvent) => void;
    settingsSection?: SettingsSection | null;
  } = $props();
  const navigation = (() => {
    const context = navigationApplication();
    if (!context) throw new Error("Workspace requires the application navigation owner");
    return context;
  })();
  const shownPage = $derived(pageOf(address));
  $effect(() => { if (shownPage.startsWith("ticket:")) releasePageAhead(navigation); });
  let workspace = $state.raw<NavigationPresentation | null>(null);
  let displayedPublication = $state.raw<NavigationPublication | null>(null);
  const crews = workingCrews(() => shownRailFocus() === 0 ? workspace?.workingTickets ?? null : null);
  $effect(() => {
    const effective = navigation.selectors.effective;
    if (effective) {
      workspace = navigation.presentationFor(effective);
      displayedPublication = effective.publication;
    }
  });

  let opening = $derived(whatTheAddressOpens(address));
  let managerId=$derived(opening.openManagerId);
  // A fresh import() waits for the browser before it resolves, so each page is imported once and
  // kept.
  const selectedPaneModule = $derived.by(() => {
    if (opening.markedTicketId) return ticketView();
    if (managerId) return managerView();
    return null;
  });
  // A manager id in #/workspace/<id> opens as a Ticket that is not found, so the address is
  // corrected here; replace() keeps the broken address out of Back.
  let managerIds = $derived(
    new Set([
      ...(workspace?.managers ?? []).map((item) => item.id),
      ...(workspace?.settledManagers ?? []).map((item) => item.id)
    ])
  );
  $effect(() => {
    const corrected = correctedWorkspaceAddress(address, (id) => managerIds.has(id));
    if (corrected !== null) replaceAddress(corrected);
  });
  const avatars = createQuery(() => queries.avatars());
  const seamTicketColour = $derived.by(() => {
    const raw = opening.markedTicketId ? workspace?.rawTicketsById.get(opening.markedTicketId)?.value : undefined;
    if (raw) return seamColourOf(raw.manager_id, avatars.data);
    return opening.openManagerId ? seamColourOf(opening.openManagerId, avatars.data) : null;
  });
  const seamColour = $derived.by<string | null>(() => {
    if (onReview) return seamColourOf(null, avatars.data);
    if (externalPane) return stagePackageColour.current;
    if (opening.markedTicketId) return seamTicketColour;
    if (managerId) return seamColourOf(managerId, avatars.data);
    if (opening.chiefMarked) return seamColourOf(null, avatars.data);
    return null;
  });
  const selectedItemWorkspace = createQuery(() => ({ ...queries.managerWorkspaceContent(managerId ?? ""), enabled: managerId !== null }));
  $effect(() => {
    const current = selectedItemWorkspace.data?.id;
    if (!current || selectedItemWorkspace.data?.previous_manager_id !== managerId) return;
    const selection = address.selection;
    if (selection.kind !== "manager" && selection.kind !== "ticket") return;
    const replacement = selection.kind === "manager"
      ? { ...selection, id: current }
      : { ...selection, openedFromManagerId: current };
    replaceAddress(workspaceAddress(replacement, address.openFile, address.selectedConversationId));
  });
  let allCards = $derived(workspace?.tickets ?? []);
  let railStarts=$state({parents:0,settled:0});
  let parentWindow=$derived(navigationWindow(workspace,'rail_parents'));
  let settledWindow=$derived(navigationWindow(workspace,'settled'));
  let serverRail = $derived.by(()=>{
    if(!workspace?.globalCounts)return buildWorkspaceRail(allCards,[...(workspace?.managers ?? []),...(workspace?.settledManagers ?? [])]);
    const parents=new Set([...(parentWindow?.members ?? []),...(settledWindow?.members ?? [])].map(key=>key.id));
    const childIds=new Set(workspace.viewWindows.filter(window=>window.request.section==='active_tickets').flatMap(window=>window.members.map(key=>key.id)));
    const cards=allCards.filter(card=>childIds.has(card.id));
    const projected=buildWorkspaceRail(cards,[...workspace.managers,...workspace.settledManagers].filter(item=>parents.has(item.id)).map(item=>({...item,tickets:item.tickets.filter(ticket=>childIds.has(ticket.id))})));
    // The scoped window owns order, including the server identity tie-break.
    const settledById=new Map(projected.settledItems.map(item=>[item.id,item]));
    return {...projected,settledItems:(settledWindow?.members ?? []).flatMap(key=>{
      const item=settledById.get(key.id);return item ? [item] : [];
    })};
  });
  const staying = (item: { id: string }) => !leavingManagers.has(item.id);
  let desiredRail = $derived({...serverRail, items:serverRail.items.filter(staying), settledItems:serverRail.settledItems.filter(staying)});
  $effect(()=>{
    if(!workspace)return;
    const active=new Set([...workspace.managers.filter(item=>item.archived_at==null),...workspace.settledManagers].map(item=>item.id));
    untrack(()=>forgetArchived(active));
  });
  let presentation = $state<WorkspaceRailPresentation>({rail:buildWorkspaceRail([]), settledOpen:false});
  let railScroll = $state<HTMLElement | null>(null);
  const managerCards = () => [...(railScroll?.querySelectorAll<HTMLElement>(".manager-card:not(.chief)") ?? [])];
  // Manager cards differ in height, so the gaps around them are an estimate from the first cards.
  let managerCardHeight = $state(90);
  let managersWaiting = $state(false);
  let releaseManagerCards: (() => void) | undefined;
  const renderedRailWindow=(section:'rail_parents'|'settled')=>
    presentation.scrollPublication?.windows.find(window=>window.request.section===section);
  let rail = $derived(presentation.rail);
  let settledOpen = $derived(presentation.settledOpen);
  let drawer = $state<StageDrawer | null>(null);
  let requestedSettledOpen = $derived(drawer === "settled");
  $effect(()=>{
    if(!requestedSettledOpen)railStarts.settled=0;
    const windows:ViewWindowRequest[]=[viewWindow('rail_parents',null,{limit:LIST_WINDOW_ROWS,...(railStarts.parents ? {start:railStarts.parents} : {})})];
    if(requestedSettledOpen)windows.push(viewWindow('settled',null,{limit:LIST_WINDOW_ROWS,...(railStarts.settled ? {start:railStarts.settled} : {})}));
    navigation.owner.setDemand('workspace-rail',{windows});
  });
  onDestroy(()=>navigation.owner.setDemand('workspace-rail',undefined));
  let itemPane = $derived(opening.markedManagerId !== null);
  let railElement = $state<HTMLElement | null>(null);
  const motion = createRailMotionController(() => railElement, () => presentation, (next) => presentation = next,
    () => { releaseManagerCards?.(); releaseManagerCards = undefined; managerList?.look(); },
    () => { releaseManagerCards = railScroll && managersPaged ? holdTopRow(railScroll, managerCards) : undefined; });
  const drawnParents = $derived(renderedRailWindow('rail_parents'));
  const drawnSettled = $derived(renderedRailWindow('settled'));
  const managersPaged = $derived((drawnParents?.total ?? 0) > LIST_WINDOW_ROWS);
  const reorder = managerReorder(
    () => ({ items: rail.items, start: drawnParents?.first_position ?? 0, total: drawnParents?.total ?? rail.items.length }),
    on => motion.freeze(on, on), dismissHover, error => settleError = error,
  );
  const reorderManagers = reorder.attach;
  let managerList: ReturnType<typeof createLongList> | undefined;
  $effect(() => {
    if (!managersPaged || !railScroll) return;
    const surface = railScroll;
    untrack(() => {
      const cards = managerCards();
      if (cards.length > 1) managerCardHeight = (cards[cards.length - 1].getBoundingClientRect().top - cards[0].getBoundingClientRect().top) / (cards.length - 1);
    });
    managerList = createLongList(surface, managerCards, () => drawnParents ? { first: drawnParents.first_position, count: rail.items.length, limit: LIST_WINDOW_ROWS,
      total: drawnParents.total, rowHeight: managerCardHeight, answered: drawnParents.request.start ?? 0,
      ask: (start) => { railStarts.parents = start; } } : null, (waiting) => { managersWaiting = waiting; });
    return () => { managerList?.destroy(); managerList = undefined; };
  });
  // Hundreds of rows in one draw delay the first one, so the rows out of sight follow a tall screen.
  const FIRST_DRAW_ROWS = 60;
  /** A Settled row with its gap. */
  const SETTLED_ROW_HEIGHT = 44;
  let everyRowDrawn = $state(false);
  $effect(() => {
    if (!workspace || everyRowDrawn) return;
    const timer = setTimeout(() => everyRowDrawn = true, 16);
    return () => clearTimeout(timer);
  });
  $effect(() => {
    const next = {rail:everyRowDrawn ? desiredRail : firstRailRows(desiredRail, FIRST_DRAW_ROWS), settledOpen:requestedSettledOpen,
      scrollPublication:{publicationId:displayedPublication?.publicationId ?? null,windows:workspace?.viewWindows ?? []}};
    const parents = parentWindow;
    untrack(() => {
      if (reorder.active) reorder.checkOrder(next.rail.items, parents?.first_position ?? 0, parents?.total ?? next.rail.items.length);
      motion.update(next);
    });
  });
  function freezeRows(event: PointerEvent, leaving: boolean): void {
    if (event.pointerType === "touch" || reorder.active) return;
    const target = (leaving ? event.relatedTarget : event.target) as HTMLElement | null;
    // A hold during the first draw stops the list at its first rows.
    motion.freeze(everyRowDrawn && Boolean(target?.closest?.(".worker-row")));
  }
  let shellElement = $state<HTMLDivElement | null>(null);
  let railWidth = $state<number | null>(null);
  let measuredRailWidth = $state(272);
  // An open bottom card leaves the update card its height.
  let railStatusHeight = $state(0);
  let drag = $state.raw<{ pointer: number; offset: number } | null>(null);
  const railHidden = $derived(stageSidebar.hidden);
  let pageElement = $state<HTMLElement | null>(null);
  let pageFrame = $state<HTMLElement | null>(null);
  let pageCopies = $state<HTMLElement | null>(null);
  const sidebarMotion = createSidebarMotion(() => shellElement, () => pageFrame);
  /** Whether a page still opens as its copy shows it. */
  const copyStands = (hash: string): boolean => {
    if (hash.startsWith("#/review")) return reviewCopyStands();
    const selection = parseWorkspaceAddress(hash)?.selection;
    if (selection?.kind !== "manager" && selection?.kind !== "chief") return true;
    const owner = selection.kind === "chief" ? { kind: "chief" as const, id: "chief" } : { kind: "manager" as const, id: selection.id };
    return !userGroupsSinceLeft(workspace, owner).length;
  };
  onMount(() => startPageReturns({ frame: pageFrame!, page: pageElement!, layer: pageCopies!,
    copyStands,
    readAhead: (hash) => { const place = parseWorkspaceAddress(hash); if (place) readPage(whatTheAddressOpens(place), navigation); } }));
  let scrimElement = $state<HTMLElement | null>(null);
  $effect(() => {
    if (!phonePlace.on || !railElement || !scrimElement || !pageFrame || !pageElement || !pageCopies) return;
    const parts = { sidebar: railElement, scrim: scrimElement, frame: pageFrame, page: pageElement, copies: pageCopies };
    return untrack(() => startPhoneFrame(parts, copyStands));
  });
  $effect(() => {
    phoneTopButton.reviewWaits = reviewCount > 0;
    phoneTopButton.unreachable = unreachable;
  });
  knowTicketManagers((id) => workspace?.rawTicketsById.get(id)?.value.manager_id ?? null);
  const phoneSidebarOpen = $derived(phonePlace.layer === "sidebar");
  $effect(() => {
    // A new layout makes the measured drop positions invalid.
    void [railHidden, phoneSidebarOpen, shownRailFocus(), drawer];
    untrack(reorder.cancel);
  });
  $effect(() => registerEscapeCloser(() => {
    if (phonePlace.layer !== "sidebar") return false;
    closeSidebar();
    return true;
  }));
  /** A link in the sidebar opens its page in the place of the sidebar. */
  function pressedInSidebar(event: MouseEvent): void {
    if (!phoneSidebarOpen || event.defaultPrevented || !opensInPlace(event)) return;
    const link = (event.target as Element).closest<HTMLAnchorElement>("a[href^='#/']");
    if (!link || link.target) return;
    event.preventDefault();
    chooseInSidebar(link.hash);
  }
  function openHash(hash: string): void {
    if (phoneSidebarOpen) chooseInSidebar(hash);
    else visit(hash);
  }
  onMount(() => {
    stageSidebarPull.run = (on) => sidebarMotion.pull(on, stageSidebar.hidden);
    return () => { stageSidebarPull.run = null; };
  });
  let railHiddenBefore: boolean | null = null;
  $effect.pre(() => {
    const hidden = railHidden;
    untrack(() => { if (railHiddenBefore !== null && hidden !== railHiddenBefore) sidebarMotion.before(); });
  });
  $effect(() => {
    const hidden = railHidden;
    untrack(() => {
      if (railHiddenBefore !== null && hidden !== railHiddenBefore) sidebarMotion.after(!matchMedia(COMPACT_LAYOUT_MEDIA_QUERY).matches && !layoutChangesJump(), hidden);
      railHiddenBefore = hidden;
    });
  });
  let pageReadTimer: ReturnType<typeof setTimeout> | undefined;
  onDestroy(() => clearTimeout(pageReadTimer));
  function readPageAhead(event: PointerEvent | FocusEvent): void {
    const target = event.target as Element;
    const link = target.closest<HTMLElement>("a[data-ticket-id], .item-head");
    if (!link || (event.type !== "focusin" && event.relatedTarget instanceof Node && link.contains(event.relatedTarget))) return;
    clearTimeout(pageReadTimer);
    if (event.type === "pointerout") return;
    const markedTicketId = link.dataset.ticketId ?? null;
    const openManagerId = markedTicketId ? null : link.closest<HTMLElement>("[data-manager]")?.dataset.manager ?? null;
    const chiefMarked = link.hasAttribute("data-chief-destination");
    if (!markedTicketId && !openManagerId && !chiefMarked) return;
    const read = () => readPage({ markedTicketId, openManagerId, chiefMarked }, navigation);
    if (event.type === "focusin") read();
    else pageReadTimer = setTimeout(() => {
      if (!link.isConnected) return;
      if (markedTicketId) read();
      else warmManagerPage(navigation, openManagerId ? { kind: "manager", id: openManagerId } : { kind: "chief", id: "chief" });
    }, RAIL_HOVER_ENTER_MS);
  }
  let busyItem = $state<string | null>(null);
  let settleError = $state("");
  let hoverVisible = $state(false);
  let hoverElement = $state<HTMLDivElement | null>(null);

  let hoverInstant = $state(false);
  let hoverTarget = $state<HTMLElement | null>(null);
  let hoverFocusTarget = $state<HTMLElement | null>(null);
  let hoverBeside = $state.raw<CardAnchor | null>(null);
  let hoverTitle = $state("");
  let hoverHolder = $state.raw<PreviewHolder | null>(null);
  let restoringFocus = false;
  const hovered = holderPreview(() => ({ holder: hoverHolder, visible: hoverVisible, workspace }), crews);
  let moveFrom = $state.raw<DOMRect | null>(null);
  type HoverIntent = { pointer?: boolean; target: HTMLElement; focusTarget?: HTMLElement; title: string; holder: PreviewHolder; beside?: () => CardAnchor };
  const hover = createRailHoverController<HoverIntent>((value, instant) => {
    if (!value.target.isConnected) return;
    hoverFocusTarget = value.focusTarget ?? null;
    moveFrom = value.pointer && hoverVisible && hoverElement && hoverTarget !== value.target && !hoverBeside
      ? hoverElement.getBoundingClientRect() : null;
    // Back from the card to its own row, the card stays where it is.
    if (!hoverVisible || hoverTarget !== value.target) hoverBeside = value.beside?.() ?? null;
    hoverTarget = value.target; hoverTitle = value.title; hoverHolder = value.holder;
    hoverInstant = instant; hoverVisible = true;
    if (instant) requestAnimationFrame(() => requestAnimationFrame(() => hoverInstant = false));
  }, () => {
    hoverVisible = false;
  });
  function enterHover(value: HoverIntent, immediate = false): void {
    if (restoringFocus || reorder.active) return;
    hover.enter({ ...value, pointer: !immediate && !value.beside }, immediate);
  }
  setPageWorkerPreview((target, id) => {
    let beside: CardAnchor = { x: 0, words: false };
    const show = (immediate: boolean) => {
      const worker = workspace?.ticketsById.get(id);
      if (worker) hoverWorkerRow(target, worker, immediate, () => beside);
    };
    const move = (event: PointerEvent) => { beside = { x: event.clientX, words: false }; };
    const enter = (event: PointerEvent) => {
      if (event.pointerType === "touch" || !matchMedia("(hover: hover) and (pointer: fine)").matches) return;
      move(event); show(false);
    };
    const focus = () => {
      if (!target.matches(":focus-visible")) return;
      const words = document.createRange();
      words.selectNodeContents(target.querySelector(".page-name") ?? target);
      beside = { x: words.getBoundingClientRect().right, words: true }; show(true);
    };
    target.toggleAttribute("data-has-preview", true);
    target.addEventListener("pointerenter", enter);
    target.addEventListener("pointermove", move);
    target.addEventListener("pointerleave", hover.leave);
    target.addEventListener("focus", focus);
    target.addEventListener("blur", hover.leave);
    return { destroy() {
      target.removeEventListener("pointerenter", enter);
      target.removeEventListener("pointermove", move);
      target.removeEventListener("pointerleave", hover.leave);
      target.removeEventListener("focus", focus);
      target.removeEventListener("blur", hover.leave);
      if (hoverTarget === target) dismissHover();
    } };
  });
  function dismissHover(chosen = false): void {
    hover.dispose(); hoverVisible = false;
    if (!chosen) return;
    hoverInstant = true;
    requestAnimationFrame(() => requestAnimationFrame(() => hoverInstant = false));
  }
  onMount(() => {
    railWidth = readRailWidth(preferenceStorage());
    const outside = (event: PointerEvent) => {
      // A touch hold keeps every row preview after the finger lifts, so a press outside the
      // preview and its row is what dismisses it.
      const target = event.target as Node;
      const choosing = event.pointerType === "mouse" && hoverTarget?.contains(target) && (target as Element).closest?.("a[href]") !== null;
      if (hoverVisible && !hoverElement?.contains(target) && (!hoverTarget?.contains(target) || choosing)) dismissHover(Boolean(choosing));
    };
    const key = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || !hoverVisible || event.defaultPrevented) return;
      event.preventDefault();
      const anchor = hoverFocusTarget ?? (hoverTarget?.matches(".identity")
        ? hoverTarget.querySelector<HTMLElement>(".item-head") : hoverTarget);
      dismissHover(); restoringFocus = true;
      if (anchor?.isConnected && !anchor.contains(document.activeElement)) anchor.focus({preventScroll:true});
      restoringFocus = false;
    };
    window.addEventListener('pointerdown',outside); window.addEventListener('keydown',key);
    const stopUserScroll = listenForUserScroll(window, event => {
      const target = event.target as Node | null;
      if (hoverElement?.contains(target) || (event.type === 'keydown' && hoverTarget?.contains(target))) return;
      hover.leave();
    });
    return () => {
      stopUserScroll();
      window.removeEventListener('pointerdown',outside); window.removeEventListener('keydown',key);
      hover.dispose(); motion.dispose();
    };
  });
  $effect(() => {
    if (!railElement) return;
    const observedRail = railElement;
    const measure = () => measuredRailWidth = observedRail.getBoundingClientRect().width;
    const observer = new ResizeObserver(measure);
    measure();
    observer.observe(observedRail);
    return () => observer.disconnect();
  });
  function preferenceStorage(): Storage | null {
    try { return window.localStorage; } catch { return null; }
  }
  function setWidth(value: number | null): void {
    railWidth = value === null ? null : clampRailWidth(value);
    saveRailWidth(preferenceStorage(), railWidth);
  }
  function resizePointer(event: PointerEvent): void {
    if (drag || event.button !== 0 || !railElement) return;
    event.preventDefault();
    const grip = event.currentTarget as HTMLElement;
    grip.setPointerCapture(event.pointerId);
    drag = { pointer: event.pointerId, offset: event.clientX - railElement.getBoundingClientRect().width };
  }
  function resizeMove(event: PointerEvent): void {
    if (drag?.pointer === event.pointerId) railWidth = clampRailWidth(event.clientX - drag.offset);
  }
  function finishResize(event: PointerEvent): void {
    if (drag?.pointer !== event.pointerId) return;
    drag = null;
    saveRailWidth(preferenceStorage(), railWidth);
  }
  function resizeKey(event: KeyboardEvent): void {
    const currentWidth = railWidth ?? railElement?.getBoundingClientRect().width ?? measuredRailWidth;
    const next = railWidthForKey(currentWidth, event.key, event.shiftKey);
    if (next !== null) { event.preventDefault(); setWidth(next); }
    if (event.key === "Home") { event.preventDefault(); setWidth(null); }
  }
  function openFileOnTicket(file: ViewerTarget | null): void {
    // On a phone the file has its own entry, so to close it is to go back.
    if (!file && phonePlace.on && !phonePlace.layer) goOut();
    else visit(workspaceAddress(address.selection, file, address.selectedConversationId));
  }
  const chiefHref = workspaceAddress({ kind: "chief" });
  function ticketHref(id: string, insideItemId: string | null): string {
    return workspaceAddress(insideItemId ? { kind: "ticket", id, openedFromManagerId: insideItemId } : { kind: "ticket", id });
  }
  function managerHref(id: string): string { return workspaceAddress({ kind: "manager", id }); }
  function selectCard(id: string, insideItemId: string | null): void { openHash(ticketHref(id, insideItemId)); }
  function selectItem(id: string): void { openHash(managerHref(id)); }

  let rowMenu = $state<{ key: number; target: RailRowMenuTarget; at: { x: number; y: number } | null; row: HTMLElement; byKeyboard: boolean } | null>(null);
  let deletion: TicketDeletionDialog;
  provideTicketDeletion((id, manager) => {
    // Drop the menu's retained Ticket query before its record can disappear.
    if (rowMenu?.target.kind === "ticket" && rowMenu.target.id === id) rowMenu = null;
    deletion.open(id, manager);
  });
  let retirement: ManagerRetirementDialog;
  provideManagerDeletion((id) => {
    // Drop the menu's retained Manager query before its record can disappear.
    if (rowMenu?.target.kind === "manager" && rowMenu.target.id === id) rowMenu = null;
    retirement.open(id);
  });
  let lastPointerType = "";
  function rowMenuTarget(row: HTMLElement): RailRowMenuTarget | null {
    const href = row.getAttribute("href") ?? "";
    const ticketId = row.dataset.ticketId;
    if (ticketId) {
      const { terminal, machineId, locale } = row.dataset;
      return { kind: "ticket", id: ticketId, href, terminal: terminal === "true", machineId, locale: locale === "vps" || locale === "external" ? locale : undefined };
    }
    if (row.dataset.chiefDestination !== undefined) return { kind: "chief", href };
    const managerId = row.closest<HTMLElement>("[data-manager]")?.dataset.manager;
    if (managerId) return { kind: "manager", id: managerId, href, settled: false };
    const settledId = row.closest<HTMLElement>("[data-settled-item]")?.dataset.settledItem;
    return settledId ? { kind: "manager", id: settledId, href, settled: true } : null;
  }
  function openRowMenu(event: MouseEvent): void {
    const node = event.target as Element;
    if (event.defaultPrevented) return;
    const row = node.closest<HTMLElement>("a[data-ticket-id], a.item-head, a.settled-title")
      ?? node.closest(".identity, .settled-row")?.querySelector<HTMLElement>("a.item-head, a.settled-title");
    if (!row) return;
    event.preventDefault();
    const pointerType = "pointerType" in event ? (event as PointerEvent).pointerType : lastPointerType;
    if (pointerType === "touch") return;
    const target = rowMenuTarget(row);
    if (!target) return;
    dismissHover();
    const byKeyboard = pointerType === "";
    const box = row.getBoundingClientRect();
    rowMenu = { key: (rowMenu?.key ?? 0) + 1, target, row, byKeyboard, at: byKeyboard ? { x: box.left, y: box.bottom } : { x: event.clientX, y: event.clientY } };
  }
  // A press outside ends the menu even while a Ticket's menu awaits data, so a slow load never
  // opens it late at the old place.
  function pressOutsideRowMenu(event: PointerEvent): void {
    if (rowMenu?.at && !(event.target as Element | null)?.closest?.("[data-row-menu]")) rowMenu.at = null;
  }
  function closeRowMenu(returnFocus: boolean): void {
    if (!rowMenu) return;
    rowMenu.at = null;
    if (returnFocus && rowMenu.byKeyboard) rowMenu.row.focus();
  }
  function hoverItem(target: HTMLElement, item: WorkspaceRailItem, immediate = false, focusTarget?: HTMLElement): void {
    if(item.settled)return;
    enterHover({ target, focusTarget, title:item.title, holder:{ kind:"manager", id:item.id } }, immediate);
  }
  function hoverWorkerRow(target: HTMLElement, worker: WorkItemTicketFacts, immediate = false, beside?: () => CardAnchor): void {
    enterHover({ target, beside, title:worker.title, holder:{ kind:"ticket", id:worker.id } }, immediate);
  }

  async function settle(item: WorkspaceRailItem, settled: boolean): Promise<void> {
    busyItem = item.id; settleError = ""; dismissHover();
    try {
      await takeFromReview(`manager:${item.id}`, () => mutateJson(`/api/managers/${encodeURIComponent(item.id)}/settled`, {method:"PATCH",body:{settled}}));
    }
    catch (error) { settleError = error instanceof Error ? error.message : "The manager could not be updated."; }
    finally { busyItem = null; }
  }
</script>

{#snippet settledRow(item: WorkspaceRailItem)}
  <div class="settled-item" data-settled-item={item.id} data-rail-motion={`settled:${item.id}`}>
  <!-- svelte-ignore a11y_no_static_element_interactions, a11y_click_events_have_key_events -->
  <div class="settled-row" data-avatar-gaze onclick={(event) => { if (!(event.target as HTMLElement).closest('button, a')) selectItem(item.id); }}>
    <a use:titleWhenCut={linkLabels(item.title)} class="settled-title" href={managerHref(item.id)} draggable="false" aria-current={opening.markedManagerId === item.id ? "page" : undefined} aria-label={`Open ${linkLabels(item.title)}`} onclick={(event) => { if (!opensInPlace(event)) return; event.preventDefault(); selectItem(item.id); }} onkeydown={spaceOpensRow}><FeltAvatar owner={{kind:"manager",id:item.id}} size={32} role="settled" /><span class="settled-name">{linkLabels(item.title)}</span><ConversationSignalMark signal={item.conversationSignal} conversationId={item.conversationId} /></a>
    <button class="reopen" type="button" disabled={busyItem === item.id} aria-label={`Reopen ${linkLabels(item.title)}`} onclick={() => void settle(item,false)}>Reopen</button>
  </div>
  {#if archiveFailures.has(item.id)}<ErrorLine error={archiveFailures.get(item.id)} />{/if}
  </div>
{/snippet}

<svelte:window onpointerdowncapture={pressOutsideRowMenu} />
<TicketDeletionDialog bind:this={deletion} />
<ManagerRetirementDialog bind:this={retirement} />
<!-- svelte-ignore a11y_no_static_element_interactions -->
<section class="board-screen" data-screen="workspace" onpointerover={readPageAhead} onpointerout={readPageAhead} onfocusin={readPageAhead} oncontextmenu={openRowMenu} onpointerdowncapture={(event) => { lastPointerType = event.pointerType; }}>
    <div class="board-workspace-wrap">
      <div bind:this={shellElement} class="board-workspace-shell approved-rail-shell" class:resizing={drag !== null} class:board-workspace-shell--destination={Boolean(externalPane)} class:board-workspace-shell--chief={opening.chiefMarked && !managerId} class:board-workspace-shell--item={itemPane} class:board-workspace-shell--ticket={Boolean(opening.markedTicketId)} class:board-workspace-shell--rail-hidden={railHidden} data-sidebar-feel={sidebarFeel.current} style:--rail-width={railWidth === null ? RAIL_DEFAULT_WIDTH : `${railWidth}px`}>
        {#if wideLayout.current}<StageSeams colour={seamColour} />{/if}
        <StageTopCard {reviewCount} {unreachable} />
        {#if wideLayout.current}<SidebarFeelSwitch />{/if}
        <!-- svelte-ignore a11y_no_static_element_interactions, a11y_click_events_have_key_events -->
        <div class="phone-scrim" bind:this={scrimElement} data-phone-scrim onclick={closeSidebar}></div>
        <!-- svelte-ignore a11y_no_noninteractive_element_interactions, a11y_click_events_have_key_events, a11y_no_noninteractive_tabindex -->
        <section use:workspaceRailWash bind:this={railElement} class="board-workspace-left approved-rail workspace-rail" aria-label="Workspace" tabindex="-1" onclick={pressedInSidebar} style:--rail-status-height={`${railStatusHeight}px`}>
          <div class="rail-work">
          <ResourceState shape="block" layout="fill" loading={!workspace} hasData={Boolean(workspace)} loadingText="Loading workspace...">
          <div class="rail-work">
            <span class="order-status" role="status">{reorder.announcement}</span>
            <div use:reorderManagers role="presentation" class="active-work-scroll" onpointerover={(event) => freezeRows(event,false)} onpointerout={(event) => freezeRows(event,true)} data-active-work-scroll class:paged={managersPaged} bind:this={railScroll}>
            <WorkspaceRailCard reordering={reorder.active} id="chief" href={chiefHref} ticketHref={(id) => ticketHref(id,null)} colour={seamColourOf(null, avatars.data)} title={workspace?.chief?.label ?? CHIEF_LABEL} chief signal={workspace?.chief?.conversation_signal} conversationId={workspace?.chief?.conversation_id} selected={opening.chiefMarked} selectedTicketId={opening.markedTicketId} groups={rail.chiefGroups} workingTickets={crews.of("chief")} onSelect={() => openHash(chiefHref)} onTicket={(id) => selectCard(id,null)} onHover={(target, immediate, focusTarget) => enterHover({target,focusTarget,title:workspace?.chief?.label ?? CHIEF_LABEL,holder:{ kind:"chief", id:"chief" }}, immediate)} onWorkerHover={hoverWorkerRow} onLeave={() => hover.leave()} ></WorkspaceRailCard>
            {#if managersPaged}<LongListGap rows={drawnParents?.first_position ?? 0} rowHeight={managerCardHeight} failed={managersWaiting && navigation.selectors.unavailable} onretry={navigation.retry} />{/if}
            {#each reorder.display(rail.items) as item (item.id)}
              <WorkspaceRailCard reordering={reorder.active} id={item.id} href={managerHref(item.id)} ticketHref={(id) => ticketHref(id,item.id)} colour={seamColourOf(item.id, avatars.data)} title={item.title} signal={item.conversationSignal} conversationId={item.conversationId} selected={opening.markedManagerId === item.id} selectedTicketId={opening.markedTicketId} groups={item.groups} workingTickets={crews.of(item.id)} onSelect={() => selectItem(item.id)} onTicket={(id) => selectCard(id,item.id)} onHover={(target, immediate, focusTarget) => hoverItem(target,item,immediate,focusTarget)} onWorkerHover={hoverWorkerRow} onLeave={() => hover.leave()} ></WorkspaceRailCard>
              {#if archiveFailures.has(item.id)}<ErrorLine error={archiveFailures.get(item.id)} />{/if}
            {/each}
            {#if managersPaged}<LongListGap rows={Math.max(0, (drawnParents?.total ?? 0) - (drawnParents?.first_position ?? 0) - rail.items.length)} rowHeight={managerCardHeight} failed={managersWaiting && navigation.selectors.unavailable} onretry={navigation.retry} />{/if}
            {#if settleError}<p role="alert">{settleError}</p>{/if}
            {#if rowMenu}{#key rowMenu.key}<RailRowMenu target={rowMenu.target} at={rowMenu.at} onclose={closeRowMenu} />{/key}{/if}
            </div>
          </div>
          </ResourceState>
          <!-- Kept outside the loading region, so the one card never remounts and shows while
               the workspace cannot load. -->
          {#if railStatus}<div class="rail-status" bind:offsetHeight={railStatusHeight}>{@render railStatus()}</div>{/if}
          </div>
          <StageBottomCard {place} {reviewCount} {onReview} {selectReview} {settingsSection} settledCount={workspace ? workspace.globalCounts?.settled ?? rail.settledItems.length : null} bind:drawer>
            {#snippet settled()}
              <div class="settled" data-rail-motion="settled-section">
                {#if rail.settledItems.length}
                  <LongList class="settled-body stage-drawer-scroll" data-settled-scroll aria-label="Settled" role="group" rows={rail.settledItems} first={drawnSettled?.first_position ?? 0} total={drawnSettled?.total ?? rail.settledItems.length}
                    limit={LIST_WINDOW_ROWS} answered={drawnSettled?.request.start ?? 0} rowHeight={SETTLED_ROW_HEIGHT} failed={navigation.selectors.unavailable} key={(item) => item.id} row={settledRow}
                    ask={(start) => { railStarts.settled = start; navigation.owner.prioritizeWindow(settledWindow?.request); }} onretry={navigation.retry} />
                {:else if settledOpen && settledWindow}
                  <p class="settled-none">Nothing is settled.</p>
                {/if}
              </div>
            {/snippet}
          </StageBottomCard>
        </section>
        <!-- svelte-ignore a11y_no_noninteractive_tabindex, a11y_no_noninteractive_element_interactions -->
        <div tabindex="0" class="rail-grip" role="separator" aria-label="Resize workspace panel" aria-orientation="vertical" aria-valuemin={RAIL_MIN_WIDTH} aria-valuemax={RAIL_MAX_WIDTH} aria-valuenow={Math.round(measuredRailWidth)} onpointerdown={resizePointer} onpointermove={resizeMove} onpointerup={finishResize} onpointercancel={finishResize} onlostpointercapture={finishResize} onkeydown={resizeKey} ondblclick={() => setWidth(null)}></div>
        <!-- The page's place in the window. The page and its copies move in it: a phone's pages (lib/phone), and the page swipe of the Mac app. -->
        <div class="page-frame" data-page-frame bind:this={pageFrame} inert={phoneSidebarOpen}>
        <section
          class:board-workspace-right--destination={Boolean(externalPane)}
          class:board-workspace-right--ticket={Boolean(opening.markedTicketId)}
          class:board-workspace-right--chief={opening.chiefMarked && !managerId}
          class:board-workspace-right--item={itemPane}
          class="board-workspace-right"
          bind:this={pageElement}
          aria-label={opening.chiefMarked && !managerId ? "The Boss conversation" : itemPane ? "Manager workspace" : "Workspace inspector"}
        >
          {#if phonePlace.on && phoneTopButton.shown === 0 && !phonePageLevel(phonePlace.hash).file}<div class="phone-line"><PhoneTopButton standIn /></div>{/if}
          {#if externalPane}
            {@render externalPane()}
          {:else if opening.chiefMarked && !managerId}
            <ChiefConversation requestedConversationId={address.selectedConversationId ?? null} openedFile={address.openFile} onOpenFile={openFileOnTicket} />
          {:else if selectedPaneModule}
          <LazyRegion promise={selectedPaneModule} shape="document" layout="fill">
          {#if opening.markedTicketId}
            {#key opening.markedTicketId}
              {#await ticketView() then view}
<view.default
                id={opening.markedTicketId}
                requestedConversationId={address.selectedConversationId ?? null}
                openFile={address.openFile}
                onOpenFile={openFileOnTicket}
              />
{:catch error}
<ErrorLine {error} />
{/await}
            {/key}
          {:else if itemPane && managerId}
            {#key managerId}
              {#await managerView() then view}
<view.default
                itemId={managerId}
                page={address.selection.kind === "manager" ? address.selection.page : undefined}
                requestedConversationId={address.selectedConversationId ?? null}
                workspaceResource={{
                  data: selectedItemWorkspace.data,
                  error: selectedItemWorkspace.error,
                  isLoading: selectedItemWorkspace.isLoading
                }}
              />
{:catch error}
<ErrorLine {error} />
{/await}
            {/key}
          {/if}
          </LazyRegion>
          {:else}
            <div class="board-workspace-empty-inspector">
              <span>Select a Manager or task to open it.</span>
            </div>
          {/if}
          {#if wideLayout.current}<StageTopLine />{/if}
        </section>
        <div class="page-copies" bind:this={pageCopies}></div>
        </div>
      </div>
    </div>
</section>

<WorkspaceRailHover {moveFrom} headline={hovered.headline} bind:element={hoverElement} visible={hoverVisible} instant={hoverInstant} target={hoverTarget} title={hovered.title ?? hoverTitle} signal={hovered.signal} conversationId={hovered.conversationId} worker={hovered.worker} staff={hovered.staff} recap={hovered.recap} recapUpdatedAt={hovered.recapUpdatedAt} beside={hoverBeside} rail={railElement} recapTarget={hovered.recapTarget} onKeepOpen={() => hover.keepOpen()} onLeave={() => hover.leave()} onDismiss={dismissHover} onHeadlineOpen={dismissHover} />
<style>
  .phone-scrim { display:none; }
  .approved-rail-shell { position:relative; isolation:isolate; grid-template-columns:var(--rail-width) minmax(0,1fr); }
  /* Every element inherits a custom property, so a drag would restyle the whole list and page. */
  .rail-work, .board-workspace-right { --rail-width:initial; }
  /* Keep the rail's isolated wash layers above pane content without moving native controls out of DOM order. */
  .workspace-rail { position:relative; z-index:1; }
  .board-workspace-right { position:relative; z-index:0; }
  @media(min-width:721px) {
    .approved-rail-shell { background:var(--stage-ground); }
    .page-frame { position:relative; min-width:0; min-height:0; margin:var(--stage-gap) var(--stage-gap) var(--stage-gap) 0; border-radius:var(--stage-radius); overflow:clip; }
    .board-workspace-right { height:100%; border-radius:var(--stage-radius); background:var(--surface-1); overflow:clip; }
    .board-workspace-shell--rail-hidden .page-frame { margin-left:calc(var(--stage-gap) - var(--rail-width)); }
    .page-frame { z-index:2; }
  }
  /* The page swipe (lib/pageSwipe). The copies stand under the page while it slides off them, and
     over it while the next page arrives behind them. The layer is empty at any other time. */
  .page-frame > :global(.media-viewer) { position:absolute; }
  .page-copies { position:absolute; inset:0; z-index:1; contain:strict; pointer-events:none; }
  .page-copies:empty { display:none; }
  .page-frame:global(:is([data-page-swipe="back"], [data-page-swipe-plain])) .board-workspace-right { z-index:2; }
  .page-frame:global([data-page-swipe-plain]) { background:var(--surface-1); }
  .page-frame:global([data-page-swipe="back"]) > .board-workspace-right, .page-copies > :global([data-page-copy]) { box-shadow:var(--page-swipe-shadow); }
  .page-copies > :global([data-page-copy]) { position:absolute; inset:0; }
  /* A copy is still: an entrance must not play again in it. */
  .page-copies :global([data-page-copy] *), .page-copies :global([data-page-copy] *::before), .page-copies :global([data-page-copy] *::after) { animation:none !important; transition:none !important; }
  /* Review's cards move under the same shade (lib/review/deckMotion). */
  :global(.page-swipe-shade) { position:absolute; inset:0; background:var(--page-swipe-shade); pointer-events:none; }
  /* A size container, so the bottom card can limit an open drawer to the sidebar's height. */
  .approved-rail { container-type:size; display:flex; flex-direction:column; height:100%; min-height:0; overflow:hidden; scrollbar-gutter:auto; font-size:var(--type-sm); line-height:normal; padding:0; border-right:0; background:var(--rail-column); }
  @media(min-width:721px) {
    .approved-rail { background:transparent; padding-top:calc(var(--stage-gap) + var(--stage-card-height)); }
  }
  .rail-work { position:relative; display:flex; flex-direction:column; flex:1; min-height:0; }
  /* An open bottom card can leave less than the update card's height: its foot is cut here. */
  .workspace-rail > .rail-work { overflow-y:clip; }
  /* The wrapper clips without becoming a scroller that a hover could slide sideways. */
  .rail-work > :global(.skeleton-region--fill > .skeleton-content) { overflow:clip; }
  /* The list: one 8px rhythm with the cards around it. Every bubble stands 8px from the
     column's sides, from the next bubble, and at rest from the top and bottom cards. It shows
     no scroll bar. Each end dissolves into its card (a mask, so the list itself fades to the
     ground), --rail-edge-fade deep, and only while more of the list is out of sight past that
     end: a scroll timeline sets each depth, so an end's fade grows over its first 24px of
     travel and a list that fits shows none. The scrolling part of a bottom card fades the same
     way. A browser without scroll timelines shows no fade. */
  .active-work-scroll { flex:1; min-height:0; overflow-x:hidden; overflow-y:auto; scrollbar-width:none; padding:var(--rail-bubble-gap); scroll-padding-block:var(--rail-edge-fade); }
  .active-work-scroll, .workspace-rail :global(.stage-drawer-scroll) {
    mask-image:linear-gradient(to bottom, var(--rail-fade-edge), #000 var(--rail-fade-top), #000 calc(100% - var(--rail-fade-bottom)), var(--rail-fade-edge));
    animation:rail-fade-top linear both, rail-fade-bottom linear both;
    animation-timeline:scroll(self), scroll(self);
    animation-range:0 var(--rail-edge-fade), calc(100% - var(--rail-edge-fade)) 100%; }
  .order-status { position:absolute; width:1px; height:1px; overflow:hidden; clip-path:inset(50%); white-space:nowrap; }
  .active-work-scroll:global([data-reordering]) { position:relative; overflow-anchor:none; cursor:grabbing; touch-action:none; }
  .active-work-scroll:global([data-reordering]) :global(.manager-card-slot) { pointer-events:none; }
  .active-work-scroll :global(.manager-card-slot[data-lifted]) {
    position:relative; z-index:5; will-change:transform; border-radius:var(--rail-bubble-radius);
    box-shadow:0 6px 22px rgb(0 0 0 / 24%); touch-action:none;
  }
  .active-work-scroll :global([data-lifted][data-outside]) { opacity:.55; }
  .active-work-scroll::-webkit-scrollbar { display:none; }
  @property --rail-fade-top { syntax:"<length>"; inherits:false; initial-value:0px; }
  @property --rail-fade-bottom { syntax:"<length>"; inherits:false; initial-value:0px; }
  /* Without a scroll timeline the edge color stays unset so the mask is absent, because a
   * full-column mask costs a composite every spinner frame. */
  @keyframes rail-fade-top {
    from, to { --rail-fade-edge:transparent; }
    from { --rail-fade-top:0px; }
    to { --rail-fade-top:var(--rail-edge-fade); }
  }
  @keyframes rail-fade-bottom { from { --rail-fade-bottom:var(--rail-edge-fade); } to { --rail-fade-bottom:0px; } }

  /* Settled, in the bottom card (StageBottomCard), which gives its list the room it scrolls in. */
  .active-work-scroll.paged { overflow-anchor:none; }
  .settled { position:relative; display:flex; flex-direction:column; min-height:0; margin:0; border:0; padding:0; }
  .settled-none { margin:0; padding:2px 9px var(--space-2); font-size:var(--type-small); color:var(--tone-tertiary); }
  /* Without its own compositing layer, Chromium squashes the grip with the page and can keep
   * stale page fragments visible for seconds after some page changes. */
  .rail-grip { position:absolute; top:var(--window-top-row); bottom:0; left:var(--rail-width); width:9px; z-index:20; transform:translateX(-4px); will-change:transform; cursor:col-resize; user-select:none; background:transparent; border:0; padding:0; touch-action:none; }
  .rail-grip::after { content:""; position:absolute; top:50%; left:50%; width:var(--space-1); height:var(--space-6); transform:translate(-50%,-50%) scaleY(var(--rail-grip-rest-scale)); border-radius:var(--radius-pill); background:var(--border-color); opacity:0; pointer-events:none; transition:opacity var(--motion-base) var(--motion-ease),background var(--motion-base) var(--motion-ease),transform var(--motion-enter) var(--motion-ease); }
  .rail-grip:hover::after,.rail-grip:focus-visible::after,.resizing .rail-grip::after { opacity:1; transform:translate(-50%,-50%) scaleY(1); }
  .resizing .rail-grip::after { background:var(--text-strong); }
  .rail-status { flex:none; padding:0 var(--stage-gap); }
  .settled-item { height:calc(100% - var(--rail-row-gap)); }
  .settled-row { display:flex; align-items:center; gap:var(--space-2); box-sizing:border-box; height:100%; padding:5px 9px; margin:0; border-radius:var(--radius-md); font-size:var(--type-row); line-height:20px; cursor:pointer; }
  .settled-row:hover { color:var(--rail-tone-bright); }
  .settled-title,.reopen { border:0; background:none; font:inherit; cursor:pointer; color:var(--text-faintest); padding:0; }
  .settled-title { text-decoration:none; -webkit-touch-callout:none; }
  .settled-title { flex:1; display:flex; align-items:center; gap:var(--space-2); text-align:left; min-width:0; color:var(--rail-tone-rest); }
  .settled-name { flex:1; min-width:0; overflow:hidden; white-space:nowrap; text-overflow:ellipsis; }
  .reopen { opacity:0; margin-left:auto; color:var(--rail-tone-label); font-size:var(--type-small); }
  .settled-row:hover .reopen,.settled-row:focus-within .reopen { opacity:1; }
  button:focus-visible { outline:var(--focus-width) solid var(--focus-ring); outline-offset:2px; }
  @media(min-width:721px) {
    .workspace-rail { width:var(--rail-width); }
    .board-workspace-shell--rail-hidden:global([data-sidebar-feel="now"]) .workspace-rail { visibility:hidden; pointer-events:none; transition:visibility 0s linear var(--timing-move-duration); }
    /* Visibility is inherited, so it styles every row again. This skips the rows in one step. */
    .workspace-rail:global([data-sidebar-away]) { content-visibility:hidden; }
    .board-workspace-shell--rail-hidden .rail-grip { display:none; }
    .board-workspace-shell:global([data-sidebar-feel="now"]) .rail-status { transition:opacity var(--motion-base) var(--motion-ease) var(--motion-fast); }
    .board-workspace-shell--rail-hidden:global([data-sidebar-feel="now"]) .rail-status { opacity:0; transition:opacity var(--motion-fast) var(--motion-ease); }
  }
  :global(:root[data-artifact-viewer-swap]) .workspace-rail,
  :global(:root[data-artifact-viewer-swap]) .workspace-rail :global(:is(*, *::before, *::after)) { transition:none !important; }
  @media(prefers-reduced-motion:reduce) {
    .rail-grip::after { transition:none; }
    .workspace-rail, .board-workspace-shell--rail-hidden .workspace-rail, .page-frame, .rail-status { transition:none; }
    /* The ends' fades follow the scroll, not time, so they stay under reduced motion, where the
     * rail stops every other animation. */
    .active-work-scroll, .workspace-rail :global(.stage-drawer-scroll) { animation:rail-fade-top linear both, rail-fade-bottom linear both !important; animation-timeline:scroll(self), scroll(self) !important;
      animation-range:0 var(--rail-edge-fade), calc(100% - var(--rail-edge-fade)) 100% !important; }
  }
  @media(max-width:720px) {
    .approved-rail-shell { grid-template-columns:minmax(0,1fr); }
    .rail-grip { display:none; }
    .page-frame { position:relative; min-width:0; min-height:0; overflow:clip; touch-action:pan-y pinch-zoom; }
    .page-frame:global([data-phone-page-moves]) { pointer-events:none; }
    .board-workspace-right { height:100%; }
    .phone-line { flex:none; display:flex; align-items:center; height:var(--page-band-height); padding-inline:var(--page-gutter); margin-top:var(--page-top); }
    .page-copies > :global(.phone-page-ground) { position:absolute; inset:0; background:var(--surface-1); }
    /* The sidebar is a drawer over the page (lib/phone/sidebar). */
    .workspace-rail { position:absolute; z-index:51; top:0; bottom:0; left:0; width:min(85%,400px); background:var(--stage-ground); transform:translateX(-104%); visibility:hidden; will-change:transform; touch-action:pan-y pinch-zoom; }
    .workspace-rail:focus { outline:0; }
    .workspace-rail:global([data-phone-drawer]) { visibility:visible; transform:none; }
    .phone-scrim { display:block; position:absolute; z-index:50; inset:0; background:var(--scrim); opacity:0; visibility:hidden; touch-action:pan-y pinch-zoom; }
    .phone-scrim:global([data-phone-drawer]) { visibility:visible; opacity:1; }
  }
</style>

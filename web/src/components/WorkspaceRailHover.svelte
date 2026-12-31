<script lang="ts">
  import { visit } from "../lib/pageMove/visit";
  import { FIRST_COPY, WAITING_FOR_PROGRAM } from "../lib/conversation/dockPresentation";
  import { linkLabels } from "../lib/markdownLinks";
  import FeltAvatar from "./avatars/FeltAvatar.svelte";
  import type { AvatarOwner } from "../lib/avatars/avatars.svelte";
  import StageMark from "./StageMark.svelte";
  import { conversationPreview } from "../lib/conversation/preview.svelte";
  import { activity_holds_work } from "../../../server/conversation/activity.ts";
  import { elapsedTurnTime } from "../lib/conversation/elapsedTime.svelte";
  import HeadlinePreview from "./pageKit/HeadlinePreview.svelte";
  import { headlineTag } from "../lib/pageKit/headlines";
  import { requestBlockScroll } from "../lib/pageKit/blockScroll.svelte";
  import { workspaceAddress } from "../lib/workspaceAddress";
  import type {HolderHeadline} from "../lib/pageKit/contracts";
  import { skipPreviewTabStops } from "../lib/previewTabOrder";
  import MachineActivityMark from "./machines/MachineActivityMark.svelte";
  import MachineIdentity from "./machines/MachineIdentity.svelte";
  import { machineName as resolveMachineName, unknownActivityText, machineActivityKnown, machinePresenceLabel, machineTicketActivityLabel, EXTERNAL_LOCALE } from "../lib/ticketMachines";
  import type { ConversationSignal } from "../lib/conversationSignal";
  import { tick, untrack } from "svelte";
  import { createQuery } from "@tanstack/svelte-query";
  import { queries } from "../lib/queryCatalogue";
  import { RAIL_HOVER_RECAP_MAX_LINES } from "../lib/workspaceRailInteraction";
  import { previewWorkLabel, workspaceWorkerStage } from "../lib/workspaceRail";
  import type { WorkItemTicketFacts } from "../lib/workItemPresentation";
  import HoverRecap from "./HoverRecap.svelte";
  import { moveRailPopover, openPopover, settlePopover } from "../lib/motion/popover";
  import { placeAtLine, placeBesideCursor, roomAtLine, type Box, type CardAnchor } from "../lib/linkPreview/place";
  /* ``recapTarget`` is the agent that can be asked for a fresh recap.
   * ``onKeepOpen`` and ``onLeave`` hand the panel the same hover intent the rows use, so
   * the pointer can cross the gap and press what is inside without the panel closing. */
  let { moveFrom = null, headline = null, visible, instant, target = null, line = null, title, recap = "", recapUpdatedAt = null, worker = null, staff = null, rail = null, beside = null, signal = undefined, conversationId = null, recapTarget = null, onKeepOpen, onLeave, onDismiss, onHeadlineOpen, element = $bindable<HTMLDivElement | null>(null) }: {
    moveFrom?: DOMRect | null; headline?: HolderHeadline | null; visible: boolean; instant: boolean; target?: HTMLElement | null; line?: Box | null; title: string;
    recap?: string; recapUpdatedAt?: number | null; worker?: WorkItemTicketFacts | null;
    staff?: string | null;
    rail?: HTMLElement | null; beside?: CardAnchor | null; cards?: readonly WorkItemTicketFacts[];
    signal?: Partial<ConversationSignal>; conversationId?: string | null;
    recapTarget?: { kind: "ticket" | "manager" | "chief"; id: string } | null;
    onKeepOpen?: () => void; onLeave?: () => void;
    onDismiss?: () => void; onHeadlineOpen?: () => void;
    element?: HTMLDivElement | null;
  } = $props();
  let currentWorker = $derived(worker);
  let avatarOwner = $derived<AvatarOwner | null>(currentWorker || !recapTarget ? null
    : recapTarget.kind === "chief" ? { kind: "chief" } : recapTarget.kind === "manager" ? { kind: "manager", id: recapTarget.id } : null);
  let tag = $derived(worker ? null : headlineTag(headline));
  function openHeadline(): void {
    if (!headline) return;
    onHeadlineOpen?.();
    const chief = headline.holder_kind === "chief";
    requestBlockScroll(`holder:${headline.holder_kind}:${chief ? "chief" : headline.holder_id}`, headline.block.id);
    visit(workspaceAddress(chief || !headline.holder_id ? {kind:"chief"} : {kind:"manager",id:headline.holder_id}));
  }
  const preview = conversationPreview(() => ({ visible, target: recapTarget,
    conversationId: currentWorker?.conversation_id ?? conversationId,
    locale: currentWorker?.locale, machineId: currentWorker?.machine_id }));
  const elapsed = elapsedTurnTime(() => preview.startedAtUnixMilliseconds);
  // A Worker being prepared and a command that runs are Ticket facts, often without any conversation; the conversation's own work outranks them.
  const holdsWork = $derived(Boolean(preview.currentActivity && activity_holds_work(preview.currentActivity)));
  let workerSetup = $derived(holdsWork ? null : currentWorker?.worker_setup ?? null);
  const previewSignal = $derived(currentWorker?.conversation_signal ?? signal);
  const runningCommand = $derived(!holdsWork && previewSignal?.running_command === true);
  const showWorkClock = $derived(preview.activity === "Working");
  let activity = $derived(!recapTarget ? null : showWorkClock ? previewWorkLabel(preview.startedAtUnixMilliseconds === null ? null : elapsed.seconds)
    : runningCommand ? "Running command" : workerSetup ? (preview.waitingForProgram ? WAITING_FOR_PROGRAM : workerSetup.step === "waiting_for_skills" ? "Waiting for skills" : workerSetup.first_copy ? FIRST_COPY : "Setting up") : preview.activity);
  const health=createQuery(() => ({...queries.executorHealth(worker?.machine_id ?? ""),enabled:worker?.locale === EXTERNAL_LOCALE}));
  const machines = createQuery(() => queries.machines());
  const machineName = $derived(resolveMachineName(worker?.locale, worker?.machine_id, machines.data?.machines));
  let unknownMachine = $derived(worker?.locale === EXTERNAL_LOCALE && (health.isError || !machineActivityKnown(health.data)));
  let externalMachineHealth = $derived(health.isError ? undefined : health.data);
  let stage = $derived(unknownMachine ? { current: (worker ? machineTicketActivityLabel(externalMachineHealth, worker, machineName) : null) ?? machinePresenceLabel(externalMachineHealth, undefined, undefined, machineName) ?? `${unknownActivityText(machineName)} Last progress remains available.`, approval: "" }
    : currentWorker ? workspaceWorkerStage(currentWorker) : { current: "", approval: "" });
  let recapText = $derived(currentWorker ? currentWorker.recap ?? "" : recap);
  let recapIdentity = $derived(recapTarget ? `${recapTarget.kind}:${recapTarget.id}` : null);
  let pointerVisit = $state<{ target: HTMLElement | null; recapIdentity: string | null } | null>(null);
  let focusVisit = $state(false);
  let holdRecapHeight = $derived(visible && (focusVisit || (pointerVisit !== null && pointerVisit.target === target && pointerVisit.recapIdentity === recapIdentity)));
  $effect(() => {
    if (!visible || (pointerVisit && (pointerVisit.target !== target || pointerVisit.recapIdentity !== recapIdentity))) { pointerVisit = null; focusVisit = false; }
  });
  // The panel stands in the browser's top layer, so no box or fade around its row can cut it.
  // It stays there while hidden, so that it can fade in.
  $effect(() => {
    if (!element) return;
    // Shown again, it stands in front of a dialog that opened after it.
    if (visible && line && element.matches(":popover-open")) element.hidePopover();
    if (!element.matches(":popover-open")) element.showPopover();
  });
  let recapElement = $state<HTMLDivElement | null>(null);
  let recapLines = $state(1);
  let headlineMaxHeight = $state<number | null>(null);
  // Measure the fixed content, not the clamped recap, or the budget feeds back into itself.
  $effect(() => {
    recapText; stage; title; preview.modelLabel; activity; headline; holdRecapHeight; line;
    if (!visible || !element) return;
    const panel = element;
    const recapBox = recapElement?.querySelector<HTMLElement>("[data-recap-box]") ?? null;
    const recapFrame = recapElement;
    const budget = () => {
      const css = getComputedStyle(panel);
      const recapCss = recapBox ? getComputedStyle(recapBox) : null;
      const px = (value: string) => Number.parseFloat(value) || 0;
      const edges = (style: CSSStyleDeclaration) => px(style.paddingTop) + px(style.paddingBottom) + px(style.borderTopWidth) + px(style.borderBottomWidth);
      const outerHeight = (child: Element) => {
        const style = getComputedStyle(child);
        return child.getBoundingClientRect().height + px(style.marginTop) + px(style.marginBottom);
      };
      const fixed = [...panel.children].filter(child => child !== recapFrame);
      const request = recapBox?.querySelector(".request");
      const fixedHeight = (request ? outerHeight(request) : 0) + fixed.reduce((height, child) => height + outerHeight(child), 0);
      const recapContent = recapBox?.querySelector<HTMLElement>(".action, .static-content");
      const recapEdges = recapCss ? edges(recapCss) + px(recapCss.marginTop) + px(recapCss.marginBottom) + (recapContent ? edges(getComputedStyle(recapContent)) : 0) : 0;
      const headlineBox=panel.querySelector<HTMLElement>('[data-holder-headline]');
      if(headlineBox){
        const headlineCss=getComputedStyle(headlineBox);
        const otherFixedHeight=fixedHeight-outerHeight(headlineBox);
        const heldRecapHeight=holdRecapHeight?(recapBox?.getBoundingClientRect().height??0):0;
        headlineMaxHeight=Math.max(0,px(css.maxHeight)-edges(css)-otherFixedHeight-(holdRecapHeight ? px(recapCss?.marginTop ?? "0") : recapEdges)-px(headlineCss.marginTop)-px(headlineCss.marginBottom)-heldRecapHeight);
      }
      if (recapCss) {
        const available = px(css.maxHeight) - edges(css) - fixedHeight - recapEdges;
        recapLines = Math.min(RAIL_HOVER_RECAP_MAX_LINES, Math.max(0, Math.floor(available / px(recapCss.lineHeight))));
      }
    };
    const observer = new ResizeObserver(budget);
    for (const child of panel.children) if (child !== recapFrame) observer.observe(child);
    void tick().then(budget);
    window.addEventListener("resize", budget);
    return () => { observer.disconnect(); window.removeEventListener("resize", budget); };
  });
  let left = $state(0);
  let top = $state(0);
  /* The panel may take the pointer only where clear of the rail; a narrow window clamps it over
   * rows the pointer is travelling to. */
  let clearOfRail = $state(false);
  /* Over the message box, a press on the panel only closes it, so it never reaches a button that
   * the person cannot see. The pointer does not hold it open there, and it goes without a fade. */
  let coversDock = $state(false);
  function closeOverDock(event: MouseEvent): void {
    if (!coversDock) return;
    event.preventDefault(); event.stopPropagation();
    if (event.type === "click") onDismiss?.();
  }
  const screen = () => ({ width: window.innerWidth, height: window.innerHeight });
  $effect(() => {
    const panel = element;
    const at = line;
    if (!at || !visible || !panel) return;
    let opens = !untrack(() => instant);
    const place = () => {
      const { side, ...position } = placeAtLine(at, { width: panel.offsetWidth, height: panel.offsetHeight }, screen());
      ({ left, top } = position);
      clearOfRail = true;
      if (opens) openPopover(panel, side);
      opens = false;
    };
    const observer = new ResizeObserver(place);
    observer.observe(panel);
    void tick().then(place);
    return () => observer.disconnect();
  });
  $effect(() => {
    if (!target || !rail || !element) return;
    settlePopover(element);
    if (!visible) return;
    let from = moveFrom;
    let motion: Animation | undefined;
    const currentTarget = target;
    const currentRail = rail;
    const currentPanel = element;
    const at = beside;
    const dockElement = document.querySelector(".conversation-layer .chat-box") ?? document.querySelector(".conversation-layer");
    const place = (event?: Event) => {
      if (event) motion?.cancel();
      // A height between frames must not move the final position near the bottom edge.
      if (motion?.playState === "running") {
        motion.onfinish = () => place();
        return;
      }
      const rect = currentTarget.getBoundingClientRect();
      const { width, height } = currentPanel.getBoundingClientRect();
      // The floor is the composer's own field: the panel may pass over the dock's quiet
      // status line, so it can stay near a low row. Only a sidebar row beside the field may pass it.
      const dock = dockElement?.getBoundingClientRect();
      const floor = Math.min(window.innerHeight, dock && dock.height > 0 ? dock.top : window.innerHeight) - 12;
      if (at === null) {
        const railRight = currentRail.getBoundingClientRect().right;
        left = Math.max(12, Math.min(railRight + 8, window.innerWidth - width - 12));
        // A tall request would push the card of a low row far above the cursor.
        const besideDock = left >= railRight && dock !== undefined && dock.height > 0 && rect.top > dock.top;
        top = Math.max(12, Math.min(rect.top, (besideDock ? window.innerHeight - 12 : floor) - height));
        coversDock = dock !== undefined && left < dock.right && left + width > dock.left && top < dock.bottom && top + height > dock.top;
        clearOfRail = left >= railRight;
        if (from) {
          motion = moveRailPopover(currentPanel, from, { top, left, height, width });
          from = null;
        }
        return;
      }
      coversDock = false;
      ({ left, top } = placeBesideCursor(at, rect, { width, height }, { width: window.innerWidth, floor }));
      clearOfRail = true;
    };
    // Manifest arrival can change the height after the panel is already visible.
    const observer = new ResizeObserver(() => place());
    observer.observe(currentPanel);
    // A request can arrive while the panel is open.
    if (dockElement) observer.observe(dockElement);
    void tick().then(() => place());
    // A scroll no longer dismisses the panel, so it follows its row instead.
    window.addEventListener("resize", place); window.addEventListener("scroll", place, true);
    return () => { observer.disconnect(); window.removeEventListener("resize", place); window.removeEventListener("scroll", place, true); };
  });
</script>
<div bind:this={element} use:skipPreviewTabStops popover="manual" class="rail-hover-panel popover-panel" class:visible class:instant={instant || (coversDock && !visible)} class:interactive={visible && clearOfRail} class:at-line={line !== null} style:max-height={line ? `min(74vh, ${roomAtLine(line, screen())}px)` : undefined} style:left={`${left}px`} style:top={`${top}px`} data-rail-hover-panel aria-hidden={!visible}
  onpointerenter={(event) => {
    if (visible && event.pointerType !== "touch" && window.matchMedia("(hover: hover) and (pointer: fine)").matches)
      pointerVisit = { target, recapIdentity };
    if (!coversDock) onKeepOpen?.();
  }}
  onmousedowncapture={closeOverDock} onclickcapture={closeOverDock}
  onpointerleave={(event) => {
    pointerVisit = null;
    // A finger lifting off a control inside is not leaving. The screen dismisses a
    // touch preview on an outside press or a scroll, as it does for any row preview.
    if (event.pointerType !== "touch") onLeave?.();
  }}
  onfocusin={() => { focusVisit = true; onKeepOpen?.(); }}
  onfocusout={(event) => {
    // Focus landing somewhere outside is someone leaving. Focus landing nowhere is the
    // control they just pressed being replaced by what it did, and they are still here.
    const moved = event.relatedTarget as Node | null;
    if (moved !== null && !element?.contains(moved)) { focusVisit = false; onLeave?.(); }
  }}>
  {#snippet activityMark()}
    <MachineActivityMark working={!showWorkClock} machineId={currentWorker?.machine_id} agentHold={currentWorker ?? undefined}
      locale={currentWorker?.locale} signal={previewSignal} conversationId={currentWorker?.conversation_id ?? conversationId} />
  {/snippet}
  <div class="kicker">
    {#if currentWorker?.locale}<MachineIdentity machineId={currentWorker.machine_id} locale={currentWorker.locale} />{/if}
    <span data-preview-model>{preview.modelLabel}</span>
    <span class="activity" data-preview-activity>{#if showWorkClock}<StageMark state="current-running" aria-hidden="true" />{/if}{activity ?? ""}</span>
    {#if previewSignal?.message_for_owner}{@render activityMark()}{/if}
  </div>
  <div class="title" data-avatar-gaze>
    {#if avatarOwner}{#key avatarOwner.kind === "chief" ? "chief" : avatarOwner.id}<FeltAvatar owner={avatarOwner} size={40} role="peek" />{/key}{/if}
    <span class="title-text">{linkLabels(currentWorker?.title ?? title)}{#if staff}<span class="staff" data-preview-staff>{staff}</span>{/if}</span>
    {#if !previewSignal?.message_for_owner}{@render activityMark()}{/if}
    {#if tag}<button type="button" class="headline-tag" data-headline-status={tag.status} aria-label={`Headline: ${tag.label}`} onclick={openHeadline}>{tag.label}</button>{/if}
  </div>
  {#if recapText || recapTarget}
    <div bind:this={recapElement} class="recap-frame">
      {#key recapIdentity}
        <HoverRecap recap={recapText} updatedAt={currentWorker ? currentWorker.recap_updated_at ?? null : recapUpdatedAt ?? null} lines={recapLines} target={recapTarget} hold={holdRecapHeight} />
      {/key}
    </div>
  {/if}
  {#if !worker && headline}<div class="holder-headline" style:max-height={headlineMaxHeight===null?undefined:`${headlineMaxHeight}px`} data-holder-headline>{#key `${headline.holder_kind}:${headline.holder_id}`}<HeadlinePreview {headline}/>{/key}</div>{/if}
  {#if worker && stage.current}<div class="doing" data-machine-stage-unknown={unknownMachine ? "true" : undefined}><div class="current">{linkLabels(stage.current)}</div>{#if stage.approval}<div class="approval">{linkLabels(stage.approval)}</div>{/if}</div>{/if}
</div>
<style>
  .rail-hover-panel { box-sizing:border-box; font-size:var(--type-sm); line-height:normal; position:fixed; inset:auto; margin:0; color:inherit; width:min(var(--rail-preview-width),calc(100vw - 24px)); max-height:74vh; overflow:hidden; padding:var(--rail-preview-pad); border:0; border-radius:var(--radius-lg); background:var(--rail-preview-surface); box-shadow:var(--rail-preview-shadow); pointer-events:none; opacity:0; transform:translateX(-4px); transition:opacity var(--motion-base) var(--motion-ease),transform var(--motion-base) var(--motion-ease); }
  .visible { opacity:1; transform:none; }
  .interactive { pointer-events:auto; }
  /* On desktop it opens and goes like every popover (app.css): it fades out in its place. */
  @media (hover:hover) and (pointer:fine) and (min-width:721px) {
    .rail-hover-panel:not(.instant) { transition:opacity var(--motion-fast) var(--timing-ease),transform 0s var(--motion-fast); }
    .rail-hover-panel.visible:not(.instant) { transition:opacity var(--timing-state-duration) var(--timing-ease),transform var(--timing-state-duration) var(--timing-ease); }
  }
  .instant { transition:none; }
  .rail-hover-panel.at-line { transform:none; }
  .rail-hover-panel.at-line.visible { transition:none; -webkit-app-region:no-drag; }
  .kicker { min-height:1lh; display:flex; align-items:center; gap:var(--space-2); font-size:var(--type-small); font-weight:var(--weight-small); color:var(--tone-tertiary); margin-bottom:5px; }
  .activity { display:inline-flex; align-items:center; gap:var(--space-2); margin-left:auto; flex:none; font-variant-numeric:tabular-nums; }
  [data-preview-model] { min-width:0; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
  .title { display:flex; align-items:center; justify-content:space-between; gap:var(--space-2); font-size:var(--type-body); font-weight:var(--weight-title); line-height:1.4; color:var(--tone-strong); overflow-wrap:anywhere; }
  .title-text { flex:1; min-width:0; }
  .staff { display:block; margin-top:2px; font-size:var(--type-small); font-weight:var(--weight-small); line-height:18px; color:var(--tone-secondary); font-variant-numeric:tabular-nums; }
  .title:has(.headline-tag) .title-text { align-self:baseline; }
  .headline-tag { flex:none; align-self:baseline; white-space:nowrap; padding:0; border:0; background:none; font-family:inherit; font-size:var(--rail-label-size); font-weight:var(--rail-label-weight); line-height:inherit; font-variant-numeric:tabular-nums; cursor:pointer; }
  .headline-tag[data-headline-status=bad] { color:var(--accent-error); }
  .headline-tag[data-headline-status=attention] { color:var(--accent-attention); }
  .headline-tag[data-headline-status=good] { color:var(--accent-done); }
  .holder-headline { margin-top:var(--space-3); overflow:auto; overscroll-behavior:contain; scrollbar-width:thin; }
  .doing { margin-top:var(--space-3); font-size:var(--type-small); line-height:1.45; overflow-wrap:anywhere; }
  .doing .current { color:var(--tone-primary); font-weight:var(--weight-title); }
  .doing[data-machine-stage-unknown] .current { color:var(--tone-secondary); font-weight:normal; }
  .doing .approval { color:var(--tone-secondary); margin-top:4px; }
  @media (prefers-reduced-motion:reduce) {
    .rail-hover-panel { transition:none; transform:none; }
    @media (hover:hover) and (pointer:fine) and (min-width:721px) { .rail-hover-panel:not(.instant), .rail-hover-panel.visible:not(.instant) { transition:opacity var(--timing-state-duration) var(--timing-ease); } }
  }
</style>

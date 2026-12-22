<script lang="ts">
  import { onMount, tick, untrack } from "svelte";
  import { move, release, type MotionValues } from "../../../lib/motion/engine";
  import { MAKE_ROOM_MS } from "../../../lib/motion/timings";
  import { undoWindow } from "../../../lib/settings/undoWindow";
  import { EVERY_STAGE } from "../../../lib/settings/workflowEdits";
  import type { RemovedStage } from "../../../lib/settings/workflowSaves.svelte";
  import type { WorkerTypeRecordStage } from "../../../lib/types";
  import Button from "../../Button.svelte";
  import SettingsSectionIcon from "../SettingsSectionIcon.svelte";

  /* The path: the text for every stage, then the stages in order. A person opens a stage here. On the
     page of a Worker type they also drag it to a new place. At phone width the path is a strip that scrolls sideways. */
  let { stages, selected, sideways, label = "Stages", across = true, numbered = true, removed = null, typedName = null, hasProblem = () => false, onSelect, onReorder, onAdd, onUndo, onForget }: {
    stages: readonly PathStage[];
    selected: string;
    sideways: boolean;
    label?: string;
    /** There is text for every stage. */
    across?: boolean;
    numbered?: boolean;
    removed?: RemovedStage | null;
    /** The name that the person types now, for the open stage. */
    typedName?: string | null;
    hasProblem?: (stage: string) => boolean;
    onSelect: (stage: string) => void;
    /** The edits. Each is absent when nobody can edit the path. */
    onReorder?: (stage: string, before: string) => void;
    onAdd?: () => void;
    onUndo?: () => void;
    onForget?: (removed: RemovedStage) => void;
  } = $props();

  type PathStage = Pick<WorkerTypeRecordStage, "id" | "label" | "is_terminal" | "review_questions">;
  type Item = { key: string; stage: PathStage; number: number } | { key: string; removed: RemovedStage };
  const UNDO = "removed:";
  const items = $derived.by((): Item[] => {
    const list: Item[] = stages.map((stage, index) => ({ key: stage.id, stage, number: index + 1 }));
    if (!removed) return list;
    const at = stages.findIndex((stage) => stage.id === removed.before);
    list.splice(at < 0 ? Math.max(0, list.length - 1) : at, 0, { key: UNDO + removed.stage.id, removed });
    return list;
  });
  const canDrag = (stage: PathStage): boolean => onReorder !== undefined && !sideways && !stage.is_terminal && stage.id !== "needs_brief";
  const nameOf = (stage: PathStage): string => (stage.id === selected && typedName !== null ? typedName : stage.label).trim();

  let scroller: HTMLElement;
  let list: HTMLElement;
  let pill: HTMLElement;
  const nodes = (): HTMLElement[] => Array.from(list?.querySelectorAll<HTMLElement>("[data-path-item]") ?? []);

  /* ---------- Places ---------- */
  type Place = { x: number; y: number };
  // A place in the list, so that a scroll of the page is not a move.
  function places(): Map<string, Place> {
    const base = list.getBoundingClientRect();
    return new Map(nodes().map((node) => {
      const box = node.getBoundingClientRect();
      return [node.dataset.pathItem!, { x: box.left - base.left, y: box.top - base.top }];
    }));
  }
  /** Each item goes from where it was. A new one arrives in the space that opens for it. */
  function slide(before: Map<string, Place>): void {
    for (const node of nodes()) { release(node); node.style.transform = ""; }
    const after = places();
    for (const node of nodes()) {
      const was = before.get(node.dataset.pathItem!);
      const is = after.get(node.dataset.pathItem!)!;
      if (!was) { move(node, { opacity: 1 }, "move", { from: { opacity: 0 }, delay: MAKE_ROOM_MS }); continue; }
      const from: MotionValues = { x: was.x - is.x, y: was.y - is.y };
      if (Math.abs(from.x!) > 0.5 || Math.abs(from.y!) > 0.5) move(node, { x: 0, y: 0 }, "move", { from });
    }
  }
  let mounted = false;
  let was: Map<string, Place> | null = null;
  const order = $derived(items.map((item) => item.key).join(" "));
  $effect.pre(() => { void order; if (mounted) was = untrack(places); });
  $effect(() => {
    void order;
    if (was) slide(was);
    was = null;
  });

  /* ---------- The selected mark ---------- */
  let shownAt = -1;
  function placePill(still = false): void {
    const at = list?.querySelector<HTMLElement>('[aria-current="true"]');
    if (!at) return;
    pill.style.transition = still ? "none" : "";
    pill.style.transform = `translate(${sideways ? at.offsetLeft : 0}px, ${at.offsetTop}px)`;
    pill.style.width = sideways ? `${at.offsetWidth}px` : "";
    if (still) { void pill.offsetWidth; pill.style.transition = ""; }
    if (sideways && shownAt !== at.offsetLeft) {
      const undo = list.querySelector<HTMLElement>("[data-path-undo]");
      const undoEnd = undo ? undo.offsetLeft + undo.offsetWidth - scroller.clientWidth + 32 : 0;
      const calm = still || window.matchMedia("(prefers-reduced-motion: reduce)").matches;
      scroller.scrollTo({ left: Math.max(at.offsetLeft - 40, undoEnd), behavior: calm ? "auto" : "smooth" });
    }
    shownAt = at.offsetLeft;
  }
  $effect(() => { void order; void selected; void typedName; void stages; if (mounted) placePill(); });
  onMount(() => {
    placePill(true);
    mounted = true;
    // A font that loads late, or a new layout, moves the items and nobody chose another stage.
    let width = list.offsetWidth;
    const sizes = new ResizeObserver(() => { if (list.offsetWidth !== width) { width = list.offsetWidth; placePill(true); } });
    sizes.observe(list);
    return () => sizes.disconnect();
  });
  let wasSideways = untrack(() => sideways);
  $effect(() => { if (sideways !== wasSideways) { wasSideways = sideways; placePill(true); } });

  /* ---------- Drag ---------- */
  const START_PX = 5;
  const PAST_END_PX = 6;
  type Drag = { node: HTMLElement; id: string; pointer: number; startY: number; nodes: HTMLElement[]; boxes: DOMRect[]; at: number; to: number; on: boolean };
  let drag: Drag | null = null;
  let dragging = $state<string | null>(null);
  let dragged = false;

  function press(event: PointerEvent, stage: PathStage): void {
    dragged = false;
    if (event.button !== 0 || !canDrag(stage)) return;
    const all = nodes().filter((node) => node.dataset.drag !== undefined);
    const node = event.currentTarget as HTMLElement;
    const at = all.indexOf(node);
    drag = { node, id: stage.id, pointer: event.pointerId, startY: event.clientY, nodes: all, boxes: all.map((item) => item.getBoundingClientRect()), at, to: at, on: false };
  }
  function follow(event: PointerEvent): void {
    if (!drag || event.pointerId !== drag.pointer) return;
    const pulled = event.clientY - drag.startY;
    if (!drag.on) {
      if (Math.abs(pulled) < START_PX) return;
      drag.on = dragged = true;
      dragging = drag.id;
      release(drag.node);
      drag.node.setPointerCapture(drag.pointer);
    }
    const { boxes, at } = drag;
    const mine = boxes[at]!;
    const y = Math.max(boxes[0]!.top - mine.top - PAST_END_PX, Math.min(boxes.at(-1)!.top - mine.top + PAST_END_PX, pulled));
    const middle = mine.top + mine.height / 2 + y;
    const past = (box: DOMRect) => box.top + box.height / 2;
    drag.to = boxes.reduce((to, box, index) => {
      if (index < at && middle < past(box) + 4) return Math.min(to, index);
      if (index > at && middle > past(box) - 4) return index;
      return to;
    }, at);
    drag.node.style.transform = `translateY(${y}px)`;
    const { to } = drag;
    const aside = (index: number) => (index > at && index <= to ? -mine.height : index < at && index >= to ? mine.height : 0);
    drag.nodes.forEach((node, index) => { if (index !== at) move(node, { y: aside(index) }, "move", { hold: true }); });
    const marked = drag.nodes.findIndex((node) => node.dataset.pathItem === selected);
    if (marked >= 0) {
      pill.style.transition = marked === at ? "none" : "";
      pill.style.transform = `translate(0px, ${drag.nodes[marked]!.offsetTop + (marked === at ? y : aside(marked))}px)`;
    }
    event.preventDefault();
  }
  async function drop(event: PointerEvent): Promise<void> {
    if (!drag || event.pointerId !== drag.pointer) return;
    const { on, at, to, id } = drag;
    drag = null;
    if (!on) return;
    const from = places();
    const rest = stages.filter((stage) => stage.id !== id);
    const drags = stages.filter(canDrag);
    const next = drags.filter((stage) => stage.id !== id)[to]?.id ?? rest.find((stage) => stage.is_terminal)?.id;
    dragging = null;
    const before = order;
    if (event.type === "pointerup" && to !== at && next) onReorder?.(id, next);
    await tick();
    // The change of the order already moved them.
    if (order === before) slide(from);
    placePill();
    // The browser sends the click of this press now, and it must not open the stage.
    setTimeout(() => { dragged = false; });
  }

  function key(event: KeyboardEvent): void {
    if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return;
    const all = Array.from(list.querySelectorAll<HTMLElement>("[data-path-stage]"));
    const next = all[all.indexOf(event.currentTarget as HTMLElement) + (event.key === "ArrowUp" ? -1 : 1)];
    event.preventDefault();
    if (!next) return;
    next.focus();
    onSelect(next.dataset.pathStage!);
  }
</script>

<svelte:window onpointermove={follow} onpointerup={drop} onpointercancel={drop} />

<nav class="rail" aria-label={label} data-stage-path>
  <div class="rail-scroll" bind:this={scroller}>
    <div class="rail-list" bind:this={list}>
      <span class="pill stage-path-mark" bind:this={pill}></span>
      {#if across}
      <button type="button" class="rail-item stage-path-item" class:has-problem={hasProblem(EVERY_STAGE)} aria-current={selected === EVERY_STAGE ? "true" : undefined} data-path-item={EVERY_STAGE} data-path-stage={EVERY_STAGE} onclick={() => onSelect(EVERY_STAGE)} onkeydown={key}>
        <span class="number"><SettingsSectionIcon section="workers" /></span><span class="name">Across the workflow</span><span class="fault" title="Not saved"></span>
      </button>
      <div class="rail-gap"></div>
      {/if}
      {#each items as item (item.key)}
        {#if "removed" in item}
          <div class="rail-undo" data-path-item={item.key} data-path-undo {@attach undoWindow(() => onForget?.(item.removed))}>
            <span class="number"></span><span class="name"><s>{item.removed.stage.label}</s></span>
            <Button variant="ghost" aria-label={`Undo: put ${item.removed.stage.label} back`} onclick={onUndo}>Undo</Button>
          </div>
        {:else}
          {@const { stage } = item}
          {@const name = nameOf(stage)}
          {@const count = stage.review_questions?.length ?? 0}
          <button type="button" class="rail-item stage-path-item" class:has-problem={hasProblem(stage.id)} class:dragging={dragging === stage.id} aria-current={selected === stage.id ? "true" : undefined}
            data-path-item={stage.id} data-path-stage={stage.id} data-drag={canDrag(stage) ? "" : undefined}
            onpointerdown={(event) => press(event, stage)} onclick={() => { if (!dragged) onSelect(stage.id); }} onkeydown={key}>
            {#if numbered}<span class="number">{item.number}</span>{/if}
            <span class="name" class:blank={!name}>{name || "Stage name"}</span>
            <span class="fault" title="Not saved"></span>
            {#if count}
              <span class="count" title="Review questions"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 6.5h14v9.5h-7.5L8 19v-3H5z" /></svg>{count}</span>
            {/if}
          </button>
        {/if}
      {/each}
    </div>
    {#if onAdd}<Button variant="ghost" class="rail-add" data-add-stage onclick={onAdd}>
      <span class="number"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" aria-hidden="true"><path d="M12 6v12M6 12h12" /></svg></span>Add stage
    </Button>{/if}
  </div>
</nav>

<style>
  .rail { position:sticky; top:var(--stage-path-top, var(--space-4)); }
  .name:first-child { padding-left:5px; }
  .rail-list { position:relative; }
  .rail-item { position:relative; z-index:1; display:flex; align-items:center; gap:var(--space-2); width:100%; height:34px; padding:0 10px 0 5px; border:0; border-radius:var(--radius-md); background:transparent; color:var(--tone-secondary); font-family:var(--font-ui); font-size:var(--type-row); text-align:left; cursor:pointer; transition:color var(--motion-fast) var(--motion-ease), background var(--motion-fast) var(--motion-ease); --focus-offset:calc(-1 * var(--focus-width)); }
  .rail-item[data-drag] { touch-action:none; -webkit-user-select:none; user-select:none; }
  .name { flex:1; min-width:0; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
  .name.blank { color:var(--tone-faint-words); }
  @media (hover:hover) { @media not all and (hover:hover) and (pointer:fine) and (min-width:721px) { .rail-item:hover:not([aria-current="true"]) { color:var(--tone-strong); background:var(--state-step); } } }
  .rail-item[aria-current="true"] { color:var(--tone-primary); }
  .number { flex:none; width:20px; color:var(--tone-tertiary); font-size:var(--type-small); font-variant-numeric:tabular-nums; text-align:center; }
  .number :global(svg) { display:block; width:15px; height:15px; margin:auto; }
  .rail-item[aria-current="true"] .number { color:var(--tone-secondary); }
  .rail-gap { height:var(--space-2); }
  .pill { position:absolute; z-index:0; inset:0 0 auto; height:34px; border-radius:var(--radius-md); background:var(--wash-selected); transition:transform var(--timing-move-duration) var(--timing-ease), width var(--timing-move-duration) var(--timing-ease); }
  .count { display:inline-flex; align-items:center; gap:3px; color:var(--tone-tertiary); font-size:var(--type-small); font-variant-numeric:tabular-nums; }
  .count svg { width:13px; height:13px; }
  .fault { flex:none; width:6px; height:6px; margin-left:-14px; border-radius:var(--radius-pill); background:var(--accent-error); transform:scale(0); transition:transform var(--motion-base) var(--motion-ease); }
  .has-problem .fault { margin-left:0; transform:none; }
  .rail-undo { position:relative; z-index:1; display:flex; align-items:center; gap:var(--space-2); height:34px; padding-left:5px; color:var(--tone-tertiary); font-size:var(--type-row); }
  .rail-undo s { text-decoration-color:var(--tone-faint); }
  .rail-undo :global(.button) { padding:0 10px; }
  .rail :global(.rail-add) { justify-content:flex-start; width:100%; height:34px; margin-top:var(--space-1); padding:0 10px 0 5px; gap:var(--space-2); color:var(--tone-tertiary); font-size:var(--type-row); }
  .rail-item.dragging { z-index:5; background:var(--surface-raised); box-shadow:0 0 0 1px var(--border-raised), var(--shadow-float); color:var(--tone-strong); cursor:grabbing; }
  @media (max-width: 720px) {
    .rail { top:var(--stage-path-strip-top, 0px); z-index:4; margin:0 calc(-1 * var(--stage-path-gutter, var(--space-4))) var(--space-4); padding:6px 0; background:var(--stage-path-ground, var(--surface-1)); }
    .rail-scroll { display:flex; padding:0 var(--stage-path-gutter, var(--space-4)); overflow-x:auto; scrollbar-width:none; mask-image:linear-gradient(90deg, transparent, black 16px calc(100% - 28px), transparent); }
    .rail-list { display:flex; flex:none; }
    .rail-item, .rail :global(.rail-add) { flex:none; width:auto; height:38px; margin:0; padding:0 14px 0 8px; border-radius:var(--radius-pill); }
    .rail-gap { display:none; }
    .pill { right:auto; height:38px; border-radius:var(--radius-pill); }
    .rail-undo { flex:none; height:38px; }
    .rail-undo .name { max-width:150px; }
    .rail-undo .number { display:none; }
  }
  @media (prefers-reduced-motion: reduce) { .pill, .fault { transition:none; } }
</style>

<script lang="ts">
  import { createQuery } from "@tanstack/svelte-query";
  import { flushSync, untrack } from "svelte";
  import { design_address } from "../../../../../../server/tickets/logic/proposal_parts/addresses.ts";
  import { move, release } from "../../../../lib/motion/engine";
  import { MAKE_ROOM_MS } from "../../../../lib/motion/timings";
  import { exampleValues } from "../../../../lib/proposalCard/exampleValues";
  import type { ProposalCard as Card } from "../../../../lib/proposalCard/layout";
  import { queries } from "../../../../lib/queryCatalogue";
  import { keepTouchStill, startPartDrag, type DragHost } from "../../../../lib/settings/partDrag";
  import type { ProposalEditor } from "../../../../lib/settings/proposalEditor.svelte";
  import { htmlOf } from "../../../../lib/settings/proposalEdits";
  import type { PartKind } from "../../../../lib/settings/proposalShapes";
  import { proposalOf, stageOf } from "../../../../lib/settings/workflowEdits";
  import type { WorkflowSaves } from "../../../../lib/settings/workflowSaves.svelte";
  import Button from "../../../Button.svelte";
  import MarkdownBlock from "../../../MarkdownBlock.svelte";
  import ProposalCard from "../../../proposalCard/ProposalCard.svelte";
  import PartDetails from "./PartDetails.svelte";

  /* The proposal of a stage: the card that Review shows, with an example in it. A person presses
     a part for its details, and drags it to another place. */
  let { editor, saves, type, stage, talkHasUndo, floor, onundo }: {
    editor: ProposalEditor;
    saves: WorkflowSaves;
    type: string;
    stage: string;
    /** Undo stands beside the answer of The Boss. */
    talkHasUndo: boolean;
    /** Where the bar with the shapes begins. */
    floor: () => number;
    /** Takes back the last change, by hand or by The Boss. */
    onundo: () => void;
  } = $props();

  const FREE_TEXT = "The first draft is ready.\n\n- It covers all points of the Brief.\n- One question is still open.";
  /** The fill of a part goes this far around it. */
  const FILL_PX = 8;
  /** Room that the details need, before they are drawn. */
  const DETAILS_PX = 320;
  /** A smooth scroll starts a few frames late. */
  const STILL_MS = 100;
  const SCROLL_LIMIT_MS = 1500;

  // svelte-ignore state_referenced_locally
  const example = createQuery(() => queries.proposalExample(type, stage));
  const proposal = $derived.by(() => {
    if (editor.stage === stage) return editor.shown;
    // The stage leaves the page, and the editor is at the next one.
    const left = stageOf(saves.shown, stage);
    return left ? proposalOf(left) : {};
  });
  const structure = $derived(proposal.structure);
  const html = $derived(htmlOf(proposal));
  const card = $derived.by((): Card | null => structure ? {
    structure, values: exampleValues(structure, example.data), edited_at: null,
    design: html === null ? proposal.design ?? null : { html: design_address(html) }
  } : null);
  const canEdit = $derived(structure !== undefined && html === null);

  let paper = $state<HTMLElement>();
  const nodes = (path?: string): HTMLElement[] =>
    Array.from(paper?.querySelectorAll<HTMLElement>("[data-path]") ?? []).filter((node) => path === undefined || node.dataset.path === path);

  /* ---------- Marks: the open part, and the part in the hand ---------- */
  let inHand = $state<string | null>(null);
  $effect(() => {
    void card;
    const open = editor.details?.path;
    for (const node of nodes()) {
      node.toggleAttribute("data-open-part", node.dataset.path === open);
      node.toggleAttribute("data-in-hand", node.dataset.path === inHand);
    }
  });

  /* ---------- Each part goes to its new place ---------- */
  type Place = { x: number; y: number };
  function places(): Map<string, { node: HTMLElement; at: Place }> {
    const seen = new Map<string, number>();
    const base = paper!.getBoundingClientRect();
    return new Map(nodes().map((node) => {
      const path = node.dataset.path!, number = seen.get(path) ?? 0;
      seen.set(path, number + 1);
      const around = path.includes(".") ? node.closest(".sp-item")!.getBoundingClientRect() : base;
      const box = node.getBoundingClientRect();
      return [`${path} ${number}`, { node, at: { x: box.left - around.left, y: box.top - around.top } }];
    }));
  }
  const arrangement = $derived(JSON.stringify([proposal.design ?? null, structure?.map((part) => [part.id, part.kind === "items" ? part.parts.map(({ id }) => id) : 0]) ?? null]));
  let was: ReturnType<typeof places> | null = null;
  let isDrawn = false;
  $effect.pre(() => { void arrangement; if (isDrawn && paper) was = untrack(places); });
  $effect(() => {
    void arrangement;
    isDrawn = true;
    const before = was;
    was = null;
    if (!before?.size) return;
    for (const node of nodes()) release(node);
    for (const [key, { node, at }] of places()) {
      const old = before.get(key)?.at;
      if (untrack(() => inHand) === node.dataset.path) continue;
      if (!old) move(node, { opacity: 1, y: 0 }, "move", { from: { opacity: 0, y: 8 }, delay: MAKE_ROOM_MS });
      else if (Math.abs(old.x - at.x) > 1 || Math.abs(old.y - at.y) > 1) move(node, { x: 0, y: 0 }, "move", { from: { x: old.x - at.x, y: old.y - at.y } });
    }
  });

  /** Lights the parts that changed once, and brings the first one into view. */
  function light(paths: readonly string[]): void {
    paths.forEach((path, index) => nodes(path).forEach((node, copy) => {
      move(node, { opacity: 0 }, "colour", { from: { opacity: 1 }, pseudoElement: "::after" });
      if (index === 0 && copy === 0) show(node);
    }));
  }
  function show(node: HTMLElement): void {
    const box = node.getBoundingClientRect();
    if (box.top >= 60 && box.bottom <= floor() - 20) return;
    const calm = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    node.scrollIntoView({ block: box.height > floor() - 120 ? "start" : "center", behavior: calm ? "auto" : "smooth" });
  }
  let lit = untrack(() => editor.changed);
  $effect(() => {
    const { changed } = editor;
    if (changed === lit) return;
    lit = changed;
    untrack(() => light(changed.paths));
  });

  /* ---------- Details ---------- */
  /** The details stand beside the part, at the pointer. The part can be drawn again under them. */
  const trigger = {
    getBoundingClientRect(): DOMRect {
      const { details } = editor;
      const all = details ? nodes(details.path) : [];
      const boxes = all.map((node) => node.getBoundingClientRect());
      const box = boxes.find(({ left, right }) => details?.x !== undefined && details.x >= left && details.x <= right) ?? boxes[0];
      if (!box) return new DOMRect(0, -1000, 0, 0);
      const x = details?.x === undefined ? Math.min(box.left + 154, box.left + box.width / 2) : details.x;
      const needs = (document.querySelector<HTMLElement>("[data-part-details]")?.offsetHeight ?? DETAILS_PX) + 22;
      const top = box.top - FILL_PX, bottom = box.bottom + FILL_PX;
      const hasRoom = window.innerHeight - bottom >= needs || top >= needs;
      // A part that fills the window has the details over it, at the end of the window.
      return hasRoom ? new DOMRect(x, top, 0, bottom - top) : new DOMRect(x, window.innerHeight - needs, 0, 0);
    },
    get contextElement() { return paper; }
  };
  function closeDetails(): void {
    const path = editor.details?.path;
    editor.close();
    flushSync();
    if (path) nodes(path)[0]?.focus({ preventScroll: true });
  }

  /* ---------- Mouse, touch and keys ---------- */
  const partUnder = (event: Event): HTMLElement | null =>
    (canEdit && event.target instanceof Element ? event.target.closest<HTMLElement>("[data-path]") : null);

  function press(event: MouseEvent): void {
    if (!canEdit) return;
    const part = partUnder(event);
    // A link, a picture and a fold do nothing here.
    event.preventDefault();
    event.stopPropagation();
    if (part) editor.open(part.dataset.path!, event.detail ? { x: event.clientX } : {});
  }
  function menu(event: MouseEvent): void {
    const part = partUnder(event);
    if (!part) return;
    event.preventDefault();
    if ((event as PointerEvent).pointerType !== "touch" && inHand === null) editor.open(part.dataset.path!, { x: event.clientX });
  }
  function key(event: KeyboardEvent): void {
    const part = event.target instanceof HTMLElement && event.target.dataset.path !== undefined ? event.target : null;
    if (!part || !canEdit) return;
    const path = part.dataset.path!;
    if (event.altKey && (event.key === "ArrowUp" || event.key === "ArrowDown")) {
      event.preventDefault();
      editor.shift(path, event.key === "ArrowUp" ? -1 : 1);
      flushSync();
      nodes(path)[0]?.focus({ preventScroll: true });
    } else if (event.key === "Enter" || event.key === "ContextMenu" || (event.key === "F10" && event.shiftKey)) {
      event.preventDefault();
      editor.open(path);
    }
  }
  function undoKey(event: KeyboardEvent): void {
    if (!(event.metaKey || event.ctrlKey) || event.shiftKey || event.altKey || event.key.toLowerCase() !== "z" || !editor.canUndo && !talkHasUndo) return;
    const field = document.activeElement;
    if (field instanceof HTMLElement && (field.isContentEditable || field.matches("input, textarea, select"))) return;
    if (document.querySelector("dialog[open]")) return;
    event.preventDefault();
    onundo();
  }

  const host: DragHost = {
    card: () => paper ?? null,
    floor: () => floor(),
    proposal: () => editor.proposal,
    lifted(path) { if (path !== null) editor.close(); inHand = path; flushSync(); },
    dropped: drop,
    landed: (path) => light([path])
  };
  let shape: PartKind | undefined;
  function drop(...[at, x]: Parameters<DragHost["dropped"]>): string | null {
    if (shape) {
      const path = editor.add(shape, at?.into, at?.target, at?.side);
      openNew(path, x);
      return path;
    }
    const path = inHand!;
    if (!at) return null;
    editor.place(path, at.target, at.side);
    flushSync();
    return path;
  }
  /** Opens the details of a new part when the page stands still. Before that they can be out of view, and
   *  then they cannot take the focus. */
  export function openNew(path: string, x?: number): void {
    flushSync();
    // On the shape, a key that comes before the details are open would add the part again.
    nodes(path)[0]?.focus({ preventScroll: true });
    const from = performance.now();
    let last = NaN, since = from;
    const look = () => {
      const node = nodes(path)[0];
      if (!node || editor.stage !== stage) return;
      const { top } = node.getBoundingClientRect();
      const time = performance.now();
      if (top !== last) { last = top; since = time; }
      if (time - since < STILL_MS && time - from < SCROLL_LIMIT_MS) { requestAnimationFrame(look); return; }
      editor.open(path, { x, naming: true });
    };
    requestAnimationFrame(look);
  }
  function take(event: PointerEvent): void {
    const part = partUnder(event);
    if (part) { shape = undefined; startPartDrag(event, part, host); }
  }
  /** The bar gives a shape to the hand. */
  export function takeShape(event: PointerEvent, kind: PartKind): void {
    shape = kind;
    startPartDrag(event, event.currentTarget as HTMLElement, host, kind);
  }
  export function box(): DOMRect | null { return paper?.getBoundingClientRect() ?? null; }

  function pressOutside(event: PointerEvent): void {
    if (editor.details && !(event.target instanceof Element && event.target.closest("[data-part-details]"))) editor.close();
  }
</script>

<svelte:window onkeydown={undoKey} onpointerdowncapture={pressOutside} />

<section class="part" data-stage-proposal>
  <h3>Proposal{#if editor.canUndo && !talkHasUndo}<Button variant="ghost" class="proposal-undo" onclick={() => editor.undo()}>Undo</Button>{/if}</h3>
  <!-- svelte-ignore a11y_no_static_element_interactions -->
  <div class="paper" data-can-edit={canEdit || undefined} bind:this={paper} onclickcapture={press} oncontextmenucapture={menu} onkeydown={key} onpointerdown={take} {@attach keepTouchStill}>
    {#if !card}<div class="prose"><MarkdownBlock text={example.data?.text || FREE_TEXT} /></div>
    {:else if html !== null}{#key card}<ProposalCard {card} />{/key}
    {:else}<ProposalCard {card} editing />{/if}
  </div>
</section>
{#if editor.details}{#key editor.details}<PartDetails {editor} details={editor.details} {trigger} onclose={closeDetails} />{/key}{/if}

<style>
  .part { margin-top:var(--space-5); }
  .part > h3 { display:flex; align-items:center; height:20px; margin:0 0 var(--space-2); color:var(--tone-tertiary); font-size:var(--type-small); font-weight:var(--weight-small); }
  .part > h3 :global(.proposal-undo) { height:26px; margin:-3px calc(-1 * var(--button-pad-x)) -3px auto; color:var(--tone-secondary); font-size:var(--type-small); }
  .paper { --card-bleed:var(--page-card-pad); position:relative; padding:var(--page-card-pad); border-radius:var(--page-card-radius); background:var(--page-card-fill); overflow-wrap:anywhere; }
  .prose { color:var(--tone-primary); font-size:var(--type-body); line-height:var(--leading-body); }

  /* The fill of a part is the hover of Panels, one step stronger. It takes no room. */
  .paper :global([data-path]) { position:relative; isolation:isolate; border-radius:var(--radius-md); --focus-offset:8px; cursor:grab; -webkit-touch-callout:none; -webkit-user-select:none; user-select:none; }
  .paper :global([data-path]:active) { cursor:grabbing; }
  .paper :global([data-path]::before), .paper :global([data-path]::after) { content:""; position:absolute; z-index:-1; inset:-8px -11px; border-radius:var(--radius-md); pointer-events:none; }
  .paper :global([data-path]::before) { transition:background-color var(--motion-fast) var(--motion-ease); }
  .paper :global([data-path]::after) { background:var(--wash-selected); opacity:0; }
  .paper :global(:is(.sp-facts, .sp-item) [data-path]::before), .paper :global(:is(.sp-facts, .sp-item) [data-path]::after) { inset:-6px -8px -5px; }
  .paper :global([data-lead][data-kind="choice"] + [data-lead]::before), .paper :global([data-lead][data-kind="choice"] + [data-lead]::after) { inset-block:-5px -8px; }
  /* A row that runs to the edge of the card has a fill that runs there too. */
  .paper :global([data-path]:has(> :is(.sp-items, .sp-images)[data-as="strip"])::before), .paper :global([data-path]:has(> :is(.sp-items, .sp-images)[data-as="strip"])::after) { inset-inline:calc(-1 * var(--page-card-pad)); border-radius:0; }
  .paper :global([data-path][data-open-part]::before) { background:var(--wash-selected); }
  @media (hover:hover) { :global(body:not([data-part-drag])) .paper :global([data-path]:hover:not(:has([data-path]:is(:hover, [data-open-part])))::before) { background:var(--wash-selected); } }
  .paper :global([data-path][data-in-hand]) { opacity:.3; }
  .paper :global([data-path][data-optional] > :not(.sp-label)) { opacity:.6; }
  .paper :global([data-path] :is(a, button, summary)) { cursor:inherit; }
  .paper[data-can-edit] :global(.sp-html::after) { content:""; position:absolute; inset:0; }
  .paper[data-can-edit] :global(.sp-more) { display:none; }
  .paper[data-can-edit] :global(.sp-images[data-as="cover"] .sp-track) { overflow:visible; }

  :global(.part-line) { position:fixed; z-index:1000; border-radius:2px; background:var(--accent-bright); box-shadow:0 0 0 2px var(--surface-1); pointer-events:none; }
  :global(.part-line[hidden]) { display:none; }
  :global(.part-hand) { box-sizing:border-box; position:fixed; z-index:999; top:0; left:0; max-height:180px; overflow:hidden; padding:14px 16px; border-radius:var(--radius-md); background:var(--surface-raised); box-shadow:0 0 0 1px var(--border-raised), var(--shadow-float); color:var(--tone-strong); pointer-events:none; }
  :global(.part-hand > svg) { display:block; width:58px; height:32px; margin:-6px; }
  :global(body[data-part-drag]), :global(body[data-part-drag] *) { cursor:grabbing !important; -webkit-user-select:none; user-select:none; }
  @media (max-width: 720px) { .part > h3 { margin-left:var(--page-card-pad); } }
</style>

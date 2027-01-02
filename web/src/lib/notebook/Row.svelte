<script lang="ts">
  /* One line in the list of pages. It knows no page and no list. */
  import { opensInPlace, spaceOpensRow } from "../workspaceRailInteraction";
  import { titleWhenCut } from "../titleWhenCut";
  import { visit } from "../pageMove/visit";
  import Icon from "./Icon.svelte";

  let { href, icon, name, here, depth = 0, open = undefined, landed = false, drop = null, problem = null, drag = undefined, fold = undefined, add = undefined, menu }: {
    href: string;
    icon: string;
    name: string;
    here: boolean;
    depth?: number;
    /** Left out if there is nothing inside. */
    open?: boolean;
    /** Something just went here. */
    landed?: boolean;
    drop?: "in" | "before" | null;
    /** Why the home did not take it. */
    problem?: string | null;
    drag?: { start?: (event: DragEvent) => void; over: (event: DragEvent) => void; leave: () => void; drop: (event: DragEvent) => void; end: () => void };
    fold?: () => void;
    add?: () => void;
    menu: (at: { x: number; y: number }, row: HTMLElement) => void;
  } = $props();

  let link = $state<HTMLAnchorElement>();
  /* The page that opened shows in the list. Only the list scrolls: scrollIntoView can also move the drawer. */
  const EDGE = 24;
  $effect(() => {
    const list = here ? link!.closest(".stage-drawer-scroll") : null;
    if (!list) return;
    const row = link!.parentElement!.getBoundingClientRect(), view = list.getBoundingClientRect();
    if (row.top < view.top + EDGE) list.scrollTop += row.top - view.top - EDGE;
    else if (row.bottom > view.bottom - EDGE) list.scrollTop += row.bottom - view.bottom + EDGE;
  });
  function rightClick(event: MouseEvent): void {
    event.preventDefault();
    const box = link!.getBoundingClientRect();
    // The menu key has no place of the pointer.
    menu(event.clientX || event.clientY ? { x: event.clientX, y: event.clientY } : { x: box.left, y: box.bottom }, link!);
  }
</script>

<div class="notebook-row" class:landed class:here class:in={drop === "in"} class:before={drop === "before"} style:padding-left={`${4 + depth * 14}px`} role="presentation"
  oncontextmenu={rightClick} ondragover={drag?.over} ondragleave={drag?.leave} ondrop={drag?.drop}>
  {#if open !== undefined}
    <button type="button" class="sign fold notebook-key" class:open tabindex="-1" data-fold aria-label={open ? "Close" : "Show the pages inside"} onclick={fold}>
      <span class="rest"><Icon name={landed ? "check" : icon} /></span><span class="turn"><Icon name="chevron" size={13} /></span>
    </button>
  {:else}<span class="sign"><Icon name={landed ? "check" : icon} /></span>{/if}
  <a bind:this={link} class="notebook-link" {href} role="treeitem" aria-level={depth + 1} aria-selected={here} aria-current={here ? "page" : undefined} aria-expanded={open} draggable={drag?.start !== undefined}
    use:titleWhenCut={name} ondragstart={drag?.start} ondragend={drag?.end} onkeydown={spaceOpensRow}
    onclick={(event) => { if (event.defaultPrevented || !opensInPlace(event) || event.currentTarget.closest("[data-phone-drawer]")) return; event.preventDefault(); visit(href); }}><span class="page-name">{name}</span></a>
  {#if problem}<span class="problem" role="img" aria-label={`Not saved. ${problem}`} title={`Not saved. ${problem}`}>!</span>{/if}
  {#if add}<button type="button" class="plus notebook-key" tabindex="-1" aria-label={`New page inside ${name}`} title="New page inside" onclick={add}><Icon name="plus" size={14} /></button>{/if}
</div>

<style>
  .notebook-row { position:relative; display:flex; align-items:center; gap:var(--space-1); height:30px; padding-right:5px; border-radius:var(--radius-md); color:var(--rail-tone-rest); font-size:var(--type-row); line-height:20px; }
  .landed { background:var(--state-step); color:var(--tone-strong); }
  .in { box-shadow:inset 0 0 0 1.5px var(--accent-bright); }
  .before::before { content:""; position:absolute; inset:-1px 4px auto; height:2px; border-radius:2px; background:var(--accent-bright); }
  .page-name { display:block; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
  a { flex:1; min-width:0; padding:5px 4px 5px 3px; border-radius:var(--radius-sm); color:inherit; text-decoration:none; -webkit-touch-callout:none; --focus-offset:calc(-1 * var(--focus-width)); }
  /* The whole line opens it, except for the buttons. */
  a::after { content:""; position:absolute; inset:0; }
  button { z-index:1; border:0; background:none; cursor:pointer; }
  button, .problem { position:relative; }
  .problem { z-index:1; }
  .sign { flex:none; display:grid; place-items:center; width:22px; height:22px; padding:0; border-radius:var(--radius-sm); color:var(--tone-tertiary); }
  .landed .sign { color:var(--tone-strong); }
  .fold > * { grid-area:1/1; }
  .turn { opacity:0; transition:rotate var(--motion-base) var(--motion-ease); }
  .open .turn { rotate:90deg; }
  .plus { display:none; flex:none; place-items:center; width:20px; height:20px; padding:0; border-radius:var(--radius-sm); color:var(--tone-tertiary); }
  .problem { flex:none; display:grid; place-items:center; width:16px; height:16px; margin-right:2px; border:1.3px solid currentColor; border-radius:50%; color:var(--accent-attention); font-size:11px; font-weight:600; line-height:1; }
  .notebook-row:hover .rest { opacity:0; }
  .notebook-row:hover .turn { opacity:1; }
  .notebook-row:hover .plus { display:grid; }
  @media (hover:none) { .rest { opacity:0; } .turn { opacity:1; } .plus { display:grid; } }
  @media (prefers-reduced-motion: reduce) { .turn { transition:none; } }
</style>

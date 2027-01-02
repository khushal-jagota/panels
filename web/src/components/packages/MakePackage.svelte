<script lang="ts">
  import { visit } from "../../lib/pageMove/visit";
  import { floatingPanel } from "../../lib/floatingPanel";
  import { messageDraftKey, textDraft } from "../../lib/conversation/composerDraft";
  import { linkLabels } from "../../lib/markdownLinks";
  import { moveMenuFocus } from "../../lib/menuKeys";
  import { popoverIn, popoverOut } from "../../lib/motion/popover";
  import { workspaceAddress } from "../../lib/workspaceAddress";
  import FeltAvatar from "../avatars/FeltAvatar.svelte";

  /* The card that makes a package. The person chooses a Manager, and the chat of that Manager opens
     with the request in the composer. The person sends it. */
  let { managers }: { managers: readonly { id: string; title: string }[] } = $props();
  const REQUEST = "Write a draft so other people can hire a Manager that works like you.";
  const id = $props.id();
  let open = $state(false);
  let card = $state<HTMLButtonElement | null>(null);
  let menu = $state<HTMLElement | null>(null);
  const rows = (): HTMLElement[] => [...menu?.querySelectorAll<HTMLElement>("[role='menuitem']") ?? []];

  function choose(managerId: string): void {
    const draft = textDraft(messageDraftKey({ kind: "manager", id: managerId }));
    // Words that the person did not send yet stay in front.
    if (!draft.text.includes(REQUEST)) draft.text = [draft.text.trimEnd(), REQUEST].filter(Boolean).join("\n\n");
    visit(workspaceAddress({ kind: "manager", id: managerId, page: "conversation" }));
  }
  function close(): void { open = false; card?.focus({ preventScroll: true }); }
  function key(event: KeyboardEvent): void {
    if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); close(); return; }
    if (event.key === "Tab") { close(); return; }
    moveMenuFocus(event, rows());
  }
  function outside(event: PointerEvent): void {
    const target = event.target as Node;
    if (open && !menu?.contains(target) && !card?.contains(target)) open = false;
  }
</script>

<svelte:window onpointerdown={outside} />

<button type="button" class="make make-package" bind:this={card} aria-haspopup="menu" aria-expanded={open} aria-controls={open ? id : undefined} data-make-package data-avatar-gaze onclick={() => { open = !open; }}>
  <span class="text"><span class="name">Let others hire your Manager</span><span class="line">It makes a copy of itself without your private things.</span></span>
  <span class="crew">{#each managers.slice(0, 3) as manager (manager.id)}<FeltAvatar owner={{ kind: "manager", id: manager.id }} size={84} role="hero" />{/each}</span>
</button>
{#if open}
  <div {id} class="menu popover-panel" role="menu" aria-label="Choose a Manager" tabindex="-1" popover="manual" in:popoverIn out:popoverOut bind:this={menu} onkeydown={key}
    {@attach floatingPanel(card, "bottom-end", () => rows()[0]?.focus({ preventScroll: true }))}>
    {#each managers as manager (manager.id)}
      <button type="button" class="choice" role="menuitem" onclick={() => choose(manager.id)}><FeltAvatar owner={{ kind: "manager", id: manager.id }} size={24} role="still" /><span>{linkLabels(manager.title)}</span></button>
    {/each}
  </div>
{/if}

<style>
  .make { position:relative; display:flex; align-items:center; justify-content:space-between; gap:var(--space-5); width:100%; min-height:96px; margin-top:var(--page-block-gap); padding:0 var(--space-5) 0 var(--page-card-pad); overflow:clip; border:0; border-radius:var(--page-card-radius); background:var(--page-card-fill); box-shadow:var(--page-card-lift); font-family:var(--font-ui); text-align:left; cursor:pointer; transition:background var(--motion-fast) var(--motion-ease); --focus-offset:calc(-1 * var(--focus-width)); }
  .text { min-width:0; padding:var(--space-4) 0; }
  .text > span { display:block; }
  .name { font-size:var(--type-page-section); font-weight:var(--weight-page-section); line-height:1.3; color:var(--tone-strong); }
  .line { margin:2px 8px 0 0; font-size:var(--type-row); line-height:1.45; color:var(--tone-secondary); }
  .crew { flex:none; align-self:flex-end; display:flex; height:78px; }
  .crew :global(.felt-avatar) { margin-left:-10px; }
  .menu { min-width:200px; max-width:calc(100vw - 2 * var(--space-2)); padding:var(--space-1); overflow:auto; border:0; border-radius:var(--radius-lg); background:var(--surface-raised); box-shadow:0 0 0 1px var(--border-raised), var(--shadow-float); }
  .choice { display:flex; align-items:center; gap:var(--space-2); width:100%; min-height:32px; padding:6px 10px; border:0; border-radius:var(--radius-md); background:none; color:var(--tone-primary); font-family:var(--font-ui); font-size:var(--type-row); text-align:left; cursor:pointer; }
  .choice:focus-visible { background:var(--state-step); color:var(--tone-strong); outline:0; }
  .choice :global(.felt-avatar) { margin:-2px 0 -2px -4px; }
  .choice span { min-width:0; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
  @media (pointer: coarse) { .choice { min-height:44px; } }
</style>

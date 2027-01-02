<script lang="ts">
  import type { Editor } from "@tiptap/core";
  import { TextSelection } from "@tiptap/pm/state";
  import { computePosition, flip, offset, shift } from "@floating-ui/dom";
  import Icon from "./Icon.svelte";

  let { editor }: { editor: Editor } = $props();

  const marks = [["bold", "Bold"], ["italic", "Italic"], ["strike", "Strike"], ["code", "Code"]] as const;
  let isShown = $state(false);
  let active = $state.raw<Record<string, boolean>>({});
  let bar = $state<HTMLElement>();

  function words(): DOMRect {
    const { from, to } = editor.state.selection;
    const start = editor.view.coordsAtPos(from);
    const end = editor.view.coordsAtPos(to, -1);
    const isOneLine = start.top === end.top;
    return new DOMRect(Math.min(start.left, end.left), start.top, isOneLine ? end.left - start.left : 240, end.bottom - start.top);
  }
  async function place(): Promise<void> {
    const shown = bar;
    if (!shown) return;
    const { x, y } = await computePosition({ getBoundingClientRect: words }, shown, {
      strategy: "fixed", placement: "top", middleware: [offset(6), flip({ padding: 8 }), shift({ padding: 8 })]
    });
    Object.assign(shown.style, { left: `${x}px`, top: `${y}px` });
  }
  function read(): void {
    const { selection, doc } = editor.state;
    isShown = editor.isEditable && editor.isFocused && selection instanceof TextSelection && !selection.$from.parent.type.spec.code
      && Boolean(doc.textBetween(selection.from, selection.to, " ").trim());
    active = Object.fromEntries([...marks.map(([name]) => name), "heading"].map(name => [name, editor.isActive(name)]));
    void place();
  }
  $effect(() => {
    editor.on("transaction", read);
    editor.on("blur", read);
    editor.on("focus", read);
    return () => { editor.off("transaction", read); editor.off("blur", read); editor.off("focus", read); };
  });
  const open = (panel: HTMLElement) => { panel.showPopover(); void place(); };
  const keep = (event: Event) => event.preventDefault();
</script>

<svelte:window onscrollcapture={place} onresize={place} />

{#if isShown}
  <div class="selection-bar popover-panel" role="toolbar" aria-label="Selected words" popover="manual" bind:this={bar} {@attach open}>
    {#each marks as [name, label] (name)}
      <button type="button" class:held={active[name]} aria-label={label} aria-pressed={active[name]} title={label} onpointerdown={keep} onclick={() => void editor.chain().focus().toggleMark(name).run()}><Icon {name} /></button>
    {/each}
    <button type="button" class:held={active.heading} aria-label="Heading" aria-pressed={active.heading} title="Heading" onpointerdown={keep} onclick={() => void editor.chain().focus().toggleHeading({ level: 2 }).run()}><Icon name="h2" /></button>
  </div>
{/if}

<style>
  .selection-bar { display:flex; gap:2px; padding:4px; border-radius:var(--radius-lg); background:var(--surface-raised); box-shadow:0 0 0 1px var(--border-raised), var(--shadow-float); }
  button { display:grid; place-items:center; width:28px; height:28px; padding:0; border:0; border-radius:var(--radius-md); background:none; color:var(--tone-secondary); cursor:pointer; }
  button.held { background:var(--key-held); box-shadow:var(--key-held-shadow); color:var(--tone-strong); }
  @media (hover:hover) {
    button { transition:var(--key-motion); }
    button:hover:not(.held) { box-shadow:inset 0 0 0 99px var(--key-step), var(--key-shadow); translate:0 var(--key-lift); color:var(--tone-strong); }
    button:active:not(.held) { box-shadow:inset 0 0 0 99px var(--key-step-press), var(--key-press-shadow); translate:0 var(--key-sink); }
  }
</style>

<script lang="ts">
  import type { Editor } from "@tiptap/core";
  import { getAllContexts, onMount, untrack } from "svelte";
  import BlockHandle from "./BlockHandle.svelte";
  import type { PageDocument, PageWordsHost } from "./contracts";
  import { createEditor } from "./createEditor";
  import { markdownOf } from "./intake";
  import SelectionBar from "./SelectionBar.svelte";
  import { TypedMenu } from "./typedMenu.svelte";
  import TypedMenuPanel from "./TypedMenuPanel.svelte";
  import "./pageWords.css";

  let { text, host, form = "page", readonly = false, onchange }: {
    /** The text at the start. Later changes of it do not come into an open page. */
    text: PageDocument;
    host: PageWordsHost;
    /** A `block` stands on the page of a Manager. A long one is folded. */
    form?: "page" | "block";
    readonly?: boolean;
    onchange?: (text: PageDocument) => void;
  } = $props();

  const context = getAllContexts();
  const menu = new TypedMenu();
  let holder: HTMLElement;
  let area = $state<HTMLElement>();
  let editor = $state.raw<Editor>();
  let height = $state(0);
  let showsAll = $state(false);
  const foldedHeight = 300;
  const isFolded = $derived(form === "block" && !showsAll && height > foldedHeight + 40);

  onMount(() => untrack(() => {
    const made = createEditor({ element: holder, text, editable: !readonly, host, context, menu });
    made.on("update", () => onchange?.(made.getJSON() as PageDocument));
    editor = made;
    return () => { editor = undefined; made.destroy(); };
  }));

  /** Under the last block, a press starts a new line. */
  function writeAtEnd(): void {
    if (!editor || readonly) return;
    const { lastChild, content } = editor.state.doc;
    if (lastChild?.type.name !== "paragraph") editor.commands.insertContentAt(content.size, { type: "paragraph" });
    editor.commands.focus("end");
  }

  export function focus(at: "start" | "end" = "start"): void {
    editor?.commands.focus(at);
    // Tiptap waits for the next frame, and a fast letter would go to the old place.
    editor?.view.focus();
  }
  /** The page as Markdown, with its name as the title. */
  export function markdown(name = ""): string { return editor ? markdownOf(name, editor.getJSON() as PageDocument, host) : ""; }
</script>

<div class="page-words" class:is-block={form === "block"}>
  <div class="area" bind:this={area}>
    <div class="text" class:is-folded={isFolded} style:max-height={isFolded ? `${foldedHeight}px` : null}><div bind:this={holder} bind:clientHeight={height}></div></div>
    {#if form === "page"}
      <!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_static_element_interactions -->
      <div class="below" onclick={writeAtEnd}></div>
    {/if}
    {#if editor && area && !readonly}
      {#if form === "page"}<BlockHandle {editor} {area} />{/if}
      <SelectionBar {editor} />
    {/if}
  </div>
  {#if isFolded}<button type="button" class="show-all" onclick={() => (showsAll = true)}>Show all</button>{/if}
</div>
<TypedMenuPanel {menu} />

<style>
  .page-words { container:page-words / inline-size; }
  /* The handle stands beside the text, and the pointer must find it there. */
  .area { position:relative; margin-left:-48px; padding-left:48px; }
  .is-block .area { margin-left:0; padding-left:0; }
  @container page-words (max-width: 432px) { .area { margin-left:-24px; padding-left:24px; } }
  .below { min-height:40px; cursor:text; }
  .is-folded { overflow:hidden; mask-image:linear-gradient(to bottom, #000 calc(100% - 56px), transparent); }
  .show-all { margin-top:6px; padding:0; border:0; background:none; color:var(--tone-tertiary); font:450 var(--type-small)/18px var(--font-ui); cursor:pointer; }
  .show-all:hover { color:var(--tone-strong); }
</style>

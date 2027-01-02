<script lang="ts">
  import { queryClient } from "../queryClient";
  import type { FoundThing } from "./contracts";
  import { notebookQuery } from "./home";
  import Menu, { type MenuRow } from "./Menu.svelte";
  import type { OpenList } from "./openList.svelte";

  let { open, onclose }: { open: OpenList; onclose: () => void } = $props();

  /** So many pages that exist stand over "New page". */
  const MOST = 5;
  let words = $state("");
  let input = $state<HTMLInputElement>();
  let found = $state.raw<{ readonly words: string; readonly pages: readonly FoundThing[] }>({ words: "", pages: [] });
  let picked = $state(0);
  const typed = $derived(words.trim());

  $effect(() => {
    const asked = typed;
    let gone = false;
    void (async () => {
      const things = asked ? await open.host.find(asked, { is: "kind", kind: "page" }) : [];
      const pages = things.length ? (await queryClient.fetchQuery(notebookQuery("pages", { page_ids: things.map(({ thing }) => thing.id) }))).body.pages : [];
      if (!gone) found = { words: asked, pages: things.filter((_, index) => pages[index] && !pages[index].in_bin && !pages[index].in_lists.some(({ list_id }) => list_id === open.of.id)).slice(0, MOST) };
    })().catch(() => undefined);
    return () => { gone = true; };
  });
  // Until the answer is here, a quick Enter makes the page that somebody typed.
  const pages = $derived(found.words === typed ? found.pages : []);
  $effect(() => { picked = pages[0]?.name.toLowerCase().startsWith(typed.toLowerCase()) ? 0 : pages.length; });
  const add = (page: FoundThing | null) => { open.addRow(page?.thing.id ?? null, page?.name ?? typed); words = ""; input?.focus(); };
  const rows = $derived<MenuRow[]>([...pages.map((page): MenuRow => ({ name: page.name, line: page.line, icon: "everywhere", stays: true, run: () => add(page) })), { name: `New page “${typed}”`, icon: "plus", stays: true, run: () => add(null) }]);

  function keys(event: KeyboardEvent): void {
    event.stopPropagation();
    if (event.key === "ArrowDown" || event.key === "ArrowUp") { event.preventDefault(); picked = (picked + (event.key === "ArrowDown" ? 1 : rows.length - 1)) % rows.length; }
    else if (event.key === "Enter" && !event.isComposing) { event.preventDefault(); if (typed) rows[picked]!.run(); else onclose(); }
    else if (event.key === "Escape") { event.preventDefault(); onclose(); }
  }
  const focused = (node: HTMLInputElement) => node.focus({ preventScroll: true });
</script>

<input type="text" placeholder="Name, or a page you have" aria-label="New row" autocomplete="off" spellcheck="false" bind:this={input} bind:value={words} {@attach focused} onkeydown={keys} onblur={() => { if (!typed) onclose(); }}>
{#if input && typed}<Menu at={input} label="New row" width={300} {rows} cursor={picked} onclose={back => { if (!back) onclose(); }} />{/if}

<style>
  input { box-sizing:border-box; width:100%; height:30px; padding:0 8px; border:0; border-radius:var(--radius-md); outline:0; background:var(--surface-recessed); box-shadow:inset 0 0 0 1px var(--border-hover); color:var(--tone-strong); font:400 var(--type-row)/20px var(--font-ui); }
  input::placeholder { color:var(--tone-faint-words); }
</style>

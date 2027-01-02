<script lang="ts">
  import type { VirtualElement } from "@floating-ui/dom";
  import { createQuery } from "../createQuery";
  import { notebookQuery } from "./home";
  import Menu, { type MenuRow } from "./Menu.svelte";
  import type { OpenList } from "./openList.svelte";

  let { at, open, pages, ondone, onclose }: {
    at: Element | VirtualElement;
    open: OpenList;
    /** One, or all that are chosen. */
    pages: readonly string[];
    /** They went somewhere, so none of them is chosen any more. */
    ondone: () => void;
    onclose: (back: boolean) => void;
  } = $props();

  let isChoosing = $state(false);
  let words = $state("");
  const one = $derived(pages.length === 1);
  const them = $derived(one ? "" : `${pages.length} pages `);
  const overview = createQuery(() => notebookQuery("overview", null));
  const known = createQuery(() => notebookQuery("pages", { page_ids: pages }));
  const listsOf = (page: number) => known.data?.pages[page]?.in_lists.map(({ list_id }) => list_id) ?? [];
  const lists = $derived((overview.data?.lists ?? []).filter(({ in_bin, id }) => !in_bin && id !== open.of.id));
  /** Said before the press, because a page that goes out of a list is not gone. */
  const stays = $derived.by(() => {
    if (!one || !known.data) return "";
    const others = lists.filter(({ id }) => listsOf(0).includes(id)).map(({ name }) => name || "Untitled list");
    return others.length ? `Stays in ${others.join(", ")}` : "The page stays";
  });

  const rows = $derived<MenuRow[]>([
    ...(one ? [{ name: "Open", icon: "open" as const, run: () => open.host.open({ kind: "page", id: pages[0]!, part: null }) }] : []),
    { name: one ? "Add to a list" : `Add ${them}to a list`, icon: "list", stays: true, run: () => (isChoosing = true) },
    ...(open.of.kind === "list" ? [{ name: `Take ${them}out of ${open.name}`, icon: "takeOut" as const, line: stays, newGroup: true, run: () => { void open.takeOut(pages); ondone(); } }] : []),
    { name: one ? "Move the page to the Bin" : `Move ${them}to the Bin`, icon: "bin", danger: true, newGroup: open.of.kind !== "list", run: () => { void open.toTheBin("page", pages); ondone(); } }
  ]);
  const listRows = $derived<MenuRow[]>([
    ...lists.filter(({ id, name }) => !pages.every((_, page) => listsOf(page).includes(id)) && name.toLowerCase().includes(words.trim().toLowerCase()))
      .map(({ id, name }): MenuRow => ({ name: name || "Untitled list", icon: "list", run: () => { open.addTo(id, pages); ondone(); } })),
    { name: "New list", icon: "plus", newGroup: true, run: () => { open.addTo(null, pages); ondone(); } }
  ]);
</script>

{#if isChoosing}<Menu {at} label="Add to a list" width={240} rows={listRows} finds="Find a list" bind:words {onclose} />
{:else}<Menu {at} label={one ? "This page" : "These pages"} width={320} {rows} {onclose} />{/if}

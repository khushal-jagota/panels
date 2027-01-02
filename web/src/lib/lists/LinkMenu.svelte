<script lang="ts">
  import type { ThingAddress } from "../../../../server/shared/thing_address.ts";
  import type { NotebookChange } from "../../../../server/shared/notebook.ts";
  import type { FoundThing, LinkOnly, ListsHost } from "./contracts";
  import Menu, { type MenuRow } from "./Menu.svelte";
  import { newPageInList } from "./valueEdit.svelte";

  let { at, label, host, only, links, onadd, ontakeout, onclose }: {
    at: Element;
    label: string;
    host: ListsHost;
    only: LinkOnly;
    links: readonly ThingAddress[];
    /** `before` makes the page that the link goes to. */
    onadd: (thing: ThingAddress, before: readonly NotebookChange[]) => void;
    ontakeout: (thing: ThingAddress) => void;
    onclose: (back: boolean) => void;
  } = $props();

  let words = $state("");
  let found = $state.raw<readonly FoundThing[]>([]);
  let failed = $state(false);
  /** The words for which `found` is the answer. */
  let answered = $state<string | null>(null);
  const typed = $derived(words.trim());
  const list = $derived(only?.is === "list" ? { id: only.list_id, name: host.nameOf({ kind: "list", id: only.list_id, part: null }) } : null);

  $effect(() => {
    const asked = typed;
    let gone = false;
    host.find(asked, only).then(
      (things) => { if (!gone) { found = things; answered = asked; failed = false; } },
      () => { if (!gone) { found = []; answered = null; failed = true; } }
    );
    return () => { gone = true; };
  });

  const isSame = (one: ThingAddress, other: ThingAddress) => one.kind === other.kind && one.id === other.id && one.part === other.part;
  const rows = $derived.by((): MenuRow[] => {
    const linked: MenuRow[] = typed ? [] : links.map((thing) => ({ name: host.nameOf(thing), checked: true, run: () => ontakeout(thing) }));
    // Until the answer is here, a quick Enter must not take a row of the words before.
    const fitting = answered === typed ? found : found.filter(({ name }) => name.toLowerCase().includes(typed.toLowerCase()));
    const others: MenuRow[] = fitting.filter(({ thing }) => !links.some((one) => isSame(one, thing)))
      .map(({ thing, name, line }, index) => ({ name, line: list ? "" : line, newGroup: !index, run: () => onadd(thing, []) }));
    // Only after the answer, or a second page with this name comes too easily.
    const isNew = list && typed && answered === typed && !found.some(({ name }) => name.toLowerCase() === typed.toLowerCase());
    return [...linked, ...others, ...(isNew ? [{ name: `New in ${list.name}: “${typed}”`, icon: "plus" as const, run: () => addPage(list.id, typed) }] : [])];
  });
  function addPage(listId: string, name: string): void {
    const id = crypto.randomUUID();
    onadd({ kind: "page", id, part: null }, [newPageInList(id, name, listId)]);
  }
</script>

<Menu {at} {label} {rows} width={280} finds={list ? `Find in ${list.name}` : "Find a page, file or Worker"} bind:words
  note={failed ? "The search did not work. Type again to try once more." : typed && answered === typed && !rows.length ? "Nothing has this name." : ""} {onclose} />

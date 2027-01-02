<script lang="ts">
  import type { FieldType } from "../../../../server/shared/notebook.ts";
  import { createQuery } from "../createQuery";
  import { FIRST_TYPES, lookOf } from "./fieldTypes";
  import { notebookQuery } from "./home";
  import Menu, { type MenuRow } from "./Menu.svelte";
  import type { OpenList } from "./openList.svelte";

  let { at, open, onadd, onclose }: {
    at: Element;
    open: OpenList;
    /** A new field of this type can need one more choice. */
    onadd: (field: string, type: FieldType) => void;
    onclose: (back: boolean) => void;
  } = $props();

  const overview = createQuery(() => notebookQuery("overview", null));
  let name = $state("");
  const typed = $derived(name.trim());
  /** The lists that show this fact. */
  const inLists = (field: string): string => {
    const names = (overview.data?.lists ?? []).filter(({ id, columns }) => id !== open.of.id && columns.some(({ field_id }) => field_id === field)).map((list) => list.name || "Untitled list");
    return names.length ? `In ${names.join(", ")}` : "";
  };
  const rows = $derived.by((): MenuRow[] => {
    const types = FIRST_TYPES.map((type): MenuRow => {
      const look = lookOf({ type });
      return { name: look.name, icon: look.icon, run: () => onadd(open.addField(typed || look.name, type), type) };
    });
    const others = open.fields.filter((field) => !field.deleted && !open.isShown(field.id) && field.name.toLowerCase().includes(typed.toLowerCase()));
    return [...types, ...others.map((field, index): MenuRow => ({ name: field.name, icon: lookOf(field).icon, line: field.list_id ? "Hidden" : inLists(field.id), newGroup: !index, run: () => open.showField(field.id) }))];
  });
</script>

<Menu {at} placement="bottom-end" label="Add a field" width={250} {rows} finds="Name of the field" bind:words={name} {onclose} />

<script lang="ts" module>
  /** A menu of its own stands behind some rows, at the same place. */
  export type FieldStep = "menu" | "type" | "currency" | "links" | "from";
</script>

<script lang="ts">
  import type { Field, FieldType } from "../../../../server/shared/notebook.ts";
  import { createQuery } from "../createQuery";
  import { currencyName, findCurrencies, FIRST_TYPES, lookOf } from "./fieldTypes";
  import { notebookQuery } from "./home";
  import Menu, { type MenuRow } from "./Menu.svelte";
  import type { OpenList } from "./openList.svelte";

  let { at, open, field, step, go, onfilter, onclose }: {
    at: Element;
    open: OpenList;
    field: Field;
    step: FieldStep;
    go: (step: FieldStep) => void;
    onfilter: () => void;
    onclose: (back: boolean) => void;
  } = $props();

  const overview = createQuery(() => ({ ...notebookQuery("overview", null), enabled: step === "links" || step === "menu" }));
  let words = $state("");
  $effect(() => { void step; words = ""; });
  const lists = $derived((overview.data?.lists ?? []).filter(({ in_bin }) => !in_bin));
  const listName = (id: string) => lists.find((list) => list.id === id)?.name || open.host.nameOf({ kind: "list", id, part: null });
  const fits = (name: string) => name.toLowerCase().includes(words.trim().toLowerCase());

  /** What another part gives can only show. */
  const isOurs = $derived(field.writer === "notebook" || field.type.is === "linked_date");
  const isFact = $derived(field.list_id === null);
  const linkFields = $derived(open.fields.filter(({ type, deleted, id }) => type.is === "link" && !deleted && id !== field.id));
  const setType = (type: FieldType) => open.changeField(field, "type", type);

  function typeRows(type: FieldType): MenuRow[] {
    if (type.is === "link_back") return [{ name: `Open ${listName(type.list_id)}`, icon: "list", run: () => open.host.open({ kind: "list", id: type.list_id, part: null }) }];
    if (!isOurs) return [];
    const rows: MenuRow[] = [{ name: "Type", icon: lookOf(field).icon, line: lookOf(field).name, run: () => go("type") }];
    if (type.is === "money") rows.push({ name: "Currency", icon: "money", line: type.currency, run: () => go("currency") });
    if (type.is === "link") {
      // A fact shows in many lists, so no single list can hold its other side.
      const only = !type.only ? "Anything" : type.only.is === "list" ? listName(type.only.list_id) : kindName(type.only.kind);
      rows.push({ name: "Links to", icon: "list", line: only, run: () => go("links") });
      const line = open.host.linkFieldLine?.(field);
      if (line) rows.push({ name: line.name, checked: line.checked, icon: "mail", run: line.run });
    }
    if (type.is === "date") rows.push(
      { name: "Every year", icon: "again", checked: type.every_year, run: () => setType({ ...type, every_year: !type.every_year }) },
      { name: "Remind me on the day", icon: "bell", checked: type.remind_on_the_day, run: () => setType({ ...type, remind_on_the_day: !type.remind_on_the_day }) }
    );
    if (type.is === "linked_date" || (type.is === "date" && linkFields.length)) {
      const from = type.is === "linked_date" ? open.field(type.field_id)?.name ?? "" : "Typed here";
      rows.push({ name: "Comes from", icon: "link", line: from, run: () => go("from") });
    }
    return rows;
  }
  const sortRow = (name: string, icon: "sortUp" | "sortDown", down: boolean): MenuRow => {
    const isOn = open.sort?.field_id === field.id && open.sort.down === down;
    return { name, icon, checked: isOn, newGroup: !down, run: () => open.sortBy(isOn ? null : { field_id: field.id, down }) };
  };
  const mainRows = $derived.by((): MenuRow[] => {
    const narrowed = field.type.is === "link" && field.type.only?.is === "list", isBack = field.type.is === "link_back";
    return [
      ...typeRows(field.type),
      sortRow("Sort up", "sortUp", false), sortRow("Sort down", "sortDown", true),
      { name: "Filter", icon: "filter", run: onfilter },
      { name: "Hide", icon: "hidden", run: () => open.hideField(field.id) },
      ...(isOurs && open.of.kind === "list" && !narrowed && !isBack
        ? [{ name: "Use it in every list", icon: "everywhere" as const, checked: isFact, newGroup: true, run: () => open.changeField(field, "list_id", isFact ? open.of.id : null) }] : []),
      ...(isOurs && !isFact && !isBack ? [{ name: "Delete this field", icon: "bin" as const, danger: true, newGroup: narrowed, run: () => open.deleteField(field) }] : [])
    ];
  });

  function takeType(type: FieldType): void {
    if (type.is !== field.type.is) setType(type);
    if (type.is === "money") go("currency");
    else if (type.is === "link") go("links");
  }
  const typesRows = $derived(FIRST_TYPES.map((type): MenuRow => ({ name: lookOf({ type }).name, icon: lookOf({ type }).icon, checked: type.is === (field.type.is === "linked_date" ? "date" : field.type.is), run: () => takeType(type) })));

  const kindName = (kind: string) => open.host.kinds.find((one) => one.kind === kind)?.name ?? kind;
  const linkRows = $derived.by((): MenuRow[] => {
    const { type } = field;
    if (type.is !== "link") return [];
    const row = (name: string, icon: "link" | "list", only: typeof type.only): MenuRow => ({ name, icon, checked: JSON.stringify(type.only) === JSON.stringify(only), run: () => setType({ ...type, only }) });
    return [
      row("Anything", "link", null),
      ...open.host.kinds.map(({ kind, name }, index) => ({ ...row(name, "link", { is: "kind", kind }), newGroup: !index })),
      // The other side of a list needs one list on this side.
      ...(isFact ? [] : lists.filter(({ id }) => id !== open.of.id).map(({ id, name }, index) => ({ ...row(name || "Untitled list", "list", { is: "list", list_id: id }), newGroup: !index })))
    ].filter(({ name }) => fits(name));
  });
  const currencyRows = $derived.by((): MenuRow[] => {
    const { type } = field;
    return type.is !== "money" ? [] : findCurrencies(words, type.currency).map((currency) => ({ name: currencyName(currency), line: currency, checked: currency === type.currency, run: () => setType({ is: "money", currency }) }));
  });
  const fromRows = $derived.by((): MenuRow[] => {
    const { type } = field, from = type.is === "linked_date" ? type.field_id : null;
    return [
      { name: "Typed here", icon: "text", checked: from === null, run: () => { if (from !== null) setType({ is: "date", every_year: false, remind_on_the_day: false }); } },
      ...linkFields.map(({ id, name }, index): MenuRow => ({ name, icon: "link", newGroup: index ? false : "The date of what stands in", checked: id === from, run: () => setType({ is: "linked_date", field_id: id }) }))
    ];
  });
</script>

{#key step}
  {#if step === "menu"}<Menu {at} label={field.name} width={250} rows={mainRows} names={isOurs || field.type.is === "link_back" ? { label: "Name of the field", name: field.name, take: name => open.changeField(field, "name", name) } : undefined} {onclose} />
  {:else if step === "type"}<Menu {at} label={`Type of ${field.name}`} width={200} rows={typesRows} {onclose} />
  {:else if step === "currency"}<Menu {at} label={`Currency of ${field.name}`} width={250} rows={currencyRows} finds="Find a currency" bind:words {onclose} />
  {:else if step === "links"}<Menu {at} label={`What ${field.name} links to`} width={240} rows={linkRows} finds="Links to" bind:words {onclose} />
  {:else}<Menu {at} label={`Where ${field.name} comes from`} width={250} rows={fromRows} {onclose} />{/if}
{/key}

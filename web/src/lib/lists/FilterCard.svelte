<script lang="ts">
  import type { Field, Filter, FilterTest } from "../../../../server/shared/notebook.ts";
  import type { ThingAddress } from "../../../../server/shared/thing_address.ts";
  import DateField from "../dates/DateField.svelte";
  import type { FoundThing, ValueHost } from "./contracts";
  import Icon from "./Icon.svelte";
  import Menu, { type MenuRow } from "./Menu.svelte";
  import Popover from "./Popover.svelte";
  import { sayDay } from "./sayValue";

  let { at, field, filter, host, onchange, onclose }: {
    at: Element;
    field: Field;
    filter: Filter;
    host: ValueHost;
    /** The rows follow each change. */
    onchange: (filter: Filter) => void;
    onclose: (back: boolean) => void;
  } = $props();

  const type = $derived(field.type);
  const test = $derived(filter.test);
  const set = (test: FilterTest | null) => onchange({ ...filter, test });
  const emptyRow = $derived<MenuRow>({ name: "Empty", newGroup: true, stays: true, checked: filter.or_empty, run: () => onchange({ ...filter, or_empty: !filter.or_empty }) });

  // ---- Things to choose from ----
  let words = $state("");
  let found = $state.raw<readonly FoundThing[]>([]);
  const isLink = $derived(type.is === "link" || type.is === "link_back");
  $effect(() => {
    if (!isLink) return;
    let gone = false;
    const only = type.is === "link" ? type.only : type.is === "link_back" ? { is: "list" as const, list_id: type.list_id } : null;
    host.find(words.trim(), only).then((things) => { if (!gone) found = things; }, () => { if (!gone) found = []; });
    return () => { gone = true; };
  });
  const flip = <One,>(all: readonly One[], one: One, same: (other: One) => boolean): One[] => (all.some(same) ? all.filter((other) => !same(other)) : [...all, one]);
  const rows = $derived.by((): MenuRow[] => {
    if (type.is === "choice") {
      const ids = test?.is === "one_of" ? test.choice_ids : [];
      return [...field.choices.map(({ id, name, colour }): MenuRow => ({ name, colour, stays: true, checked: ids.includes(id), run: () => set({ is: "one_of", choice_ids: flip(ids, id, (other) => other === id) }) })), emptyRow];
    }
    if (type.is === "check") {
      const checked = test?.is === "checked" ? test.checked : null;
      return ([["Checked", true], ["Not checked", false]] as const).map(([name, wants]) => ({ name, stays: true, checked: checked === wants, run: () => set(checked === wants ? null : { is: "checked", checked: wants }) }));
    }
    const things = test?.is === "links_to" ? test.things : [];
    const row = (thing: ThingAddress, name: string): MenuRow => {
      const same = (other: ThingAddress) => other.kind === thing.kind && other.id === thing.id && other.part === thing.part;
      return { name, stays: true, checked: things.some(same), run: () => set({ is: "links_to", things: flip(things, thing, same) }) };
    };
    const others = found.filter(({ thing }) => !things.some(({ kind, id }) => kind === thing.kind && id === thing.id));
    return [...(words.trim() ? [] : things.map((thing) => row(thing, host.nameOf(thing)))), ...others.map(({ thing, name }) => row(thing, name)), emptyRow];
  });

  // ---- From and to ----
  const isDay = $derived(type.is === "date" || type.is === "linked_date"), isNumber = $derived(type.is === "number" || type.is === "money");
  let end = $state<"from" | "to">("from");
  const days = $derived(test?.is === "days" ? test : { is: "days" as const, from: null, to: null });
  const numbers = $derived(test?.is === "numbers" ? test : { is: "numbers" as const, from: null, to: null });
  const setNumber = (side: "from" | "to", typed: string) => { const number = Number(typed); set({ ...numbers, [side]: typed.trim() && !Number.isNaN(number) ? number : null }); };
  const first = (input: HTMLInputElement) => { queueMicrotask(() => input.focus({ preventScroll: true })); };
  const keys = (event: KeyboardEvent) => { if (event.key === "Enter" && !event.isComposing) { event.preventDefault(); onclose(true); } };
</script>

{#if isDay || isNumber || ["text", "mail", "phone"].includes(type.is)}
  <Popover {at} role="dialog" label={`Filter by ${field.name}`} width={isDay ? 268 : 230} {onclose}>
    <div class="card">
      {#if isDay}
        <div class="ends">{#each ["from", "to"] as const as side (side)}
          <button type="button" class="list-key" aria-pressed={end === side} onclick={() => (end = side)}><small>{side === "from" ? "From" : "To"}</small>{days[side] ? sayDay({ is: "text" }, days[side], "") : "Any day"}</button>
        {/each}</div>
        {@const day = days[end]}
        {#key end}<DateField value={day ? { day, time: null } : null} onpick={({ day }) => { set({ ...days, [end]: day }); if (end === "from") end = "to"; else onclose(true); }} />{/key}
        {#if days.from || days.to}<button type="button" class="filter-line disclosure-row" onclick={() => { set(null); end = "from"; }}><Icon name="close" /><span>Any day</span></button>{/if}
      {:else if isNumber}
        {#each ["from", "to"] as const as side (side)}<label><span>{side === "from" ? "From" : "To"}</span><input type="text" inputmode="decimal" value={numbers[side] ?? ""} {@attach side === "from" ? first : undefined} oninput={event => setNumber(side, event.currentTarget.value)} onkeydown={keys}></label>{/each}
      {:else}
        <input type="text" placeholder={`${field.name} contains`} aria-label={`${field.name} contains`} autocomplete="off" spellcheck="false" value={test?.is === "has_words" ? test.words : ""} {@attach first}
          oninput={event => set(event.currentTarget.value ? { is: "has_words", words: event.currentTarget.value } : null)} onkeydown={keys}>
      {/if}
      {#if field.id !== "name"}<button type="button" class="filter-line disclosure-row" role="checkbox" aria-checked={filter.or_empty} onclick={emptyRow.run}><span>Empty</span>{#if filter.or_empty}<Icon name="check" />{/if}</button>{/if}
    </div>
  </Popover>
{:else}
  <Menu {at} label={`Filter by ${field.name}`} width={isLink ? 260 : 230} {rows} finds={isLink ? "Find by name" : undefined} bind:words {onclose} />
{/if}

<style>
  .card { display:grid; gap:2px; }
  input { box-sizing:border-box; width:100%; height:32px; padding:0 10px; border:0; border-radius:9px; outline:0; background:var(--popover-well); color:var(--tone-strong); font:400 var(--type-row)/20px var(--font-ui); }
  input::placeholder { color:var(--tone-faint-words); }
  label { display:flex; align-items:center; gap:8px; padding-left:10px; color:var(--tone-tertiary); font:450 var(--type-small)/20px var(--font-ui); }
  label span { flex:none; width:34px; }
  .ends { display:grid; grid-template-columns:1fr 1fr; gap:4px; padding:6px 10px 0; }
  .ends button { display:grid; gap:1px; padding:5px 10px 6px; border:0; border-radius:var(--radius-md); background:none; color:var(--tone-primary); font:450 var(--type-small)/18px var(--font-ui); text-align:start; cursor:pointer; }
  .ends button[aria-pressed="true"] { background:var(--popover-well); color:var(--tone-strong); }
  .ends small { color:var(--tone-tertiary); font-size:inherit; }
  .filter-line { display:flex; align-items:center; gap:9px; width:100%; min-height:32px; padding:6px 10px; border:0; border-radius:var(--radius-md); background:none; color:var(--tone-primary); font:450 var(--type-small)/20px var(--font-ui); text-align:start; cursor:pointer; }
  .filter-line span { flex:1; }
  .filter-line :global(svg) { color:var(--tone-tertiary); }
</style>

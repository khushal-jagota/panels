<script lang="ts">
  import type { Column, Field } from "../../../../server/shared/notebook.ts";
  import { read_address } from "../../../../server/shared/thing_address.ts";
  import FieldValue from "./FieldValue.svelte";
  import { lookOf } from "./fieldTypes";
  import Icon from "./Icon.svelte";
  import NewRow from "./NewRow.svelte";
  import type { OpenList } from "./openList.svelte";
  import { sayNumber } from "./sayValue";
  import { whyStopped } from "./waiting.svelte";
  import type { ShownRow } from "./withChanges";

  let { open, most, readOnly, isField, chosen = $bindable(), onfield, onadd, onrow, onsorted }: {
    open: OpenList;
    /** In the text of a page, only the first rows show. */
    most: number | null;
    readOnly: boolean;
    /** The menu of this field is open. */
    isField: (field: Field) => boolean;
    chosen: readonly string[];
    onfield: (field: Field, at: HTMLElement) => void;
    onadd: (at: HTMLElement) => void;
    onrow: (row: ShownRow, event: MouseEvent) => void;
    /** Somebody moved a row, and a sort holds the rows. */
    onsorted: () => void;
  } = $props();

  const ROW = 37, NAME_WIDTH = 240, ADD_WIDTH = 36, NARROWEST = 60;

  // ---- Columns ----
  let widening = $state.raw<{ readonly field: string; readonly width: number } | null>(null);
  const widthOf = (id: string, usual: number): number => (widening?.field === id ? widening.width : open.view?.widths[id] ?? usual);
  const LETTER = 7.4, AROUND = 24, AROUND_LINK = 29, WIDEST = 340;
  /** For a field without a chosen width: its name and its first values fit. It stays while somebody scrolls. */
  const fitting = new Map<string, number>();
  function fit(field: Field): number {
    const known = fitting.get(field.id);
    if (known) return known;
    const words = (row: ShownRow): number => {
      const means = row.values[field.id]?.means;
      return means?.is === "text" ? means.text.length * LETTER : means?.is === "links" ? means.to.reduce((sum, thing) => sum + open.host.nameOf(thing).length * LETTER + AROUND_LINK, 0) : 0;
    };
    const width = Math.min(WIDEST, Math.round(Math.max(lookOf(field).width, field.name.length * LETTER + AROUND + 20, ...open.rows.map((row) => words(row) + AROUND))));
    if (open.rows.length) fitting.set(field.id, width);
    return width;
  }
  const columnWidth = (field: Field): number => widthOf(field.id, fit(field));
  const nameWidth = $derived(widthOf("name", NAME_WIDTH));
  const width = $derived(nameWidth + open.columns.reduce((sum, field) => sum + columnWidth(field), 0) + (readOnly ? 0 : ADD_WIDTH));
  const isNumber = ({ type }: Field) => type.is === "number" || type.is === "money";
  function widen(event: PointerEvent, field: string, from: number): void {
    event.preventDefault();
    const edge = event.currentTarget as HTMLElement, start = event.clientX;
    edge.setPointerCapture(event.pointerId);
    edge.onpointermove = ({ clientX }) => { widening = { field, width: Math.max(NARROWEST, Math.round(from + clientX - start)) }; };
    edge.onpointerup = edge.onpointercancel = (end) => {
      edge.onpointermove = edge.onpointerup = edge.onpointercancel = null;
      if (end.type === "pointerup" && widening && widening.width !== from) open.setWidth(field, widening.width);
      widening = null;
    };
  }

  let dragged = $state<string | null>(null);
  let before = $state.raw<{ readonly field: string | null } | null>(null);
  function overField(event: DragEvent, index: number): void {
    if (!dragged) return;
    event.preventDefault();
    const { left, width } = (event.currentTarget as HTMLElement).getBoundingClientRect();
    before = { field: (event.clientX < left + width / 2 ? open.columns[index] : open.columns[index + 1])?.id ?? null };
  }
  function dropField(event: DragEvent): void {
    if (!dragged || !before) return;
    event.preventDefault();
    event.stopPropagation();
    const order = open.columns.map(({ id }) => id), at = order.indexOf(dragged);
    if (before.field !== dragged && before.field !== (order[at + 1] ?? null)) open.moveField(dragged, before.field);
    dragged = before = null;
  }

  // ---- Rows ----
  let body = $state<HTMLElement>();
  const rows = $derived(most === null ? open.rows : open.rows.slice(0, most));
  const above = $derived(most === null ? open.from : 0);
  const below = $derived(most === null && open.total !== null ? Math.max(0, open.total - above - rows.length) : 0);
  /** The rows that the window shows. The page around the list scrolls, and not the list. */
  function look(): void {
    if (!body || most !== null) return;
    const { top } = body.getBoundingClientRect();
    open.look(Math.max(0, Math.floor(-top / ROW)), Math.max(0, Math.ceil((window.innerHeight - top) / ROW)));
  }
  $effect(() => {
    void open.total;
    look();
    let frame = 0;
    const later = () => { frame ||= requestAnimationFrame(() => { frame = 0; look(); }); };
    window.addEventListener("scroll", later, { capture: true, passive: true });
    window.addEventListener("resize", later);
    return () => { cancelAnimationFrame(frame); window.removeEventListener("scroll", later, { capture: true }); window.removeEventListener("resize", later); };
  });

  let isOver = $state(false), isWriting = $state(false);
  $effect(() => { open.resting = isOver || isWriting; });
  $effect(() => () => { open.resting = false; });
  /** A field or a menu of a value is open. A value that only has the focus holds no row. */
  const writes = (event: FocusEvent, to: EventTarget | null) => { isWriting = to instanceof Element && body!.contains(to) && to.matches("input, .popover-panel, .popover-panel *") && event.type !== "blur"; };

  let lastChosen: number | null = null;
  async function choose(row: ShownRow, index: number, event: MouseEvent): Promise<void> {
    const at = above + index, from = lastChosen;
    lastChosen = at;
    if (event.shiftKey && from !== null) chosen = [...new Set([...chosen, ...await open.pagesBetween(from, at)])];
    else chosen = chosen.includes(row.page_id) ? chosen.filter((id) => id !== row.page_id) : [...chosen, row.page_id];
  }

  let carried = $state.raw<ShownRow | null>(null);
  let over = $state<string | null>(null);
  const takesRows = $derived(!readOnly && open.of.kind === "list");
  function overRow(event: DragEvent, page: string | null): void {
    if (dragged || !takesRows || !(carried || event.dataTransfer?.types.includes("text/uri-list"))) return;
    event.preventDefault();
    event.stopPropagation();
    over = page ?? "";
  }
  /** A row of this list moves, and a page from elsewhere comes in. */
  function dropRow(event: DragEvent, page: string | null): void {
    const row = carried, address = event.dataTransfer?.getData("text/uri-list").trim();
    if (dragged || !takesRows || !(row || address)) return;
    event.preventDefault();
    event.stopPropagation();
    carried = over = null;
    const thing = row ? null : read_address(address!, [location.origin]) as { kind: string; id: string } | null;
    if (thing?.kind === "page") open.addRow(thing.id, "");
    else if (row && page !== row.page_id) { if (open.sort) onsorted(); else open.moveRow(row, page); }
  }
  /** A long list draws only some rows, so the place after the last one of them is no place to drop. */
  const afterRow = (index: number): string | null => rows[index + 1]?.page_id ?? null;
  function overHalf(event: DragEvent, row: ShownRow, index: number): void {
    const { top, height } = (event.currentTarget as HTMLElement).getBoundingClientRect();
    overRow(event, event.clientY < top + height / 2 ? row.page_id : afterRow(index));
  }

  let isAdding = $state(false);
  export function addRow(): void { isAdding = true; }
  const page = (id: string) => ({ kind: "page", id, part: null });
  function press(event: MouseEvent, id: string): void {
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    open.host.open(page(id));
  }
</script>

<!-- svelte-ignore a11y_no_static_element_interactions -->
<div class="scroll" ondragend={() => { dragged = before = carried = over = null; }} ondragleave={event => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) over = null; }}>
  <table class={{ picking: chosen.length }} style:min-width={`${width}px`}>
    <colgroup><col style:width={`${nameWidth}px`}>{#each open.columns as field (field.id)}<col style:width={`${columnWidth(field)}px`}>{/each}{#if !readOnly}<col style:width={`${ADD_WIDTH}px`}>{/if}<col></colgroup>
    <thead><tr>
      <th class="name" scope="col" aria-sort={open.sort?.field_id === "name" ? (open.sort.down ? "descending" : "ascending") : undefined}>
        <button type="button" class="head list-key" disabled={readOnly} onclick={() => open.sortBy(open.sort?.field_id !== "name" ? { field_id: "name", down: false } : open.sort.down ? null : { field_id: "name", down: true })}><span>Name</span>{#if open.sort?.field_id === "name"}<Icon name={open.sort.down ? "sortDown" : "sortUp"} size={12} />{/if}</button>
        {@render edge("name", nameWidth)}
      </th>
      {#each open.columns as field, index (field.id)}
        {@const isSorted = open.sort?.field_id === field.id}
        <th scope="col" class={{ number: isNumber(field), before: before?.field === field.id, after: before?.field === null && index === open.columns.length - 1 }} aria-sort={isSorted ? (open.sort!.down ? "descending" : "ascending") : undefined}
          draggable={!readOnly && !widening} ondragstart={event => { dragged = field.id; event.dataTransfer!.effectAllowed = "move"; event.dataTransfer!.setData("text/plain", field.name); }} ondragover={event => overField(event, index)} ondrop={dropField}>
          <button type="button" class="head list-key" disabled={readOnly} aria-haspopup="menu" aria-expanded={isField(field)} title={field.name} onclick={event => onfield(field, event.currentTarget)}><span>{field.name}</span>{#if isSorted}<Icon name={open.sort!.down ? "sortDown" : "sortUp"} size={12} />{/if}</button>
          {@render edge(field.id, columnWidth(field))}
        </th>
      {/each}
      {#if !readOnly}<th class="add"><button type="button" class="key list-key" aria-label="Add a field" title="Add a field" onclick={event => onadd(event.currentTarget)}><Icon name="plus" /></button></th>{/if}
      <th class="rest"></th>
    </tr></thead>
    <tbody bind:this={body} onpointerenter={() => (isOver = true)} onpointerleave={() => (isOver = false)} onfocusin={event => writes(event, event.target)} onfocusout={event => writes(event, event.relatedTarget)}>
      {#if above}<tr class="space" style:height={`${above * ROW}px`}><td colspan="99"></td></tr>{/if}
      {#each rows as row, index (row.page_id)}
        <tr class={{ chosen: chosen.includes(row.page_id), over: over === row.page_id, last: over === "" && index === rows.length - 1 }} ondragover={event => overHalf(event, row, index)} ondrop={event => dropRow(event, over || null)}
          oncontextmenu={event => { if (!(event.target as Element).closest("input, .popover-panel")) onrow(row, event); }}>
          <td class="name">
            {#if !readOnly}<button type="button" class="tick" role="checkbox" aria-checked={chosen.includes(row.page_id)} aria-label={`Select ${row.name || "Untitled"}`} onclick={event => choose(row, index, event)}><i>{#if chosen.includes(row.page_id)}<Icon name="check" size={11} />{/if}</i></button>{/if}
            <a href={open.host.hrefOf(page(row.page_id))} onclick={event => press(event, row.page_id)} ondragstart={event => { carried = row; event.dataTransfer!.effectAllowed = "copyMove"; }}><open.host.PageIcon labelId={row.label_id} /><span>{row.name || "Untitled"}</span></a>
            {#if row.stopped}<b role="img" aria-label={`Not saved. ${whyStopped(row.stopped)}`} title={`Not saved. ${whyStopped(row.stopped)}`}>!</b>{/if}
          </td>
          {#each open.columns as field (field.id)}<td><FieldValue place="table" pageId={row.page_id} {field} value={row.values[field.id]} host={open.valueHost} label={`${field.name} of ${row.name || "Untitled"}`} {readOnly} /></td>{/each}
          {#if !readOnly}<td></td>{/if}<td class="rest"></td>
        </tr>
      {/each}
      {#if below}<tr class="space" style:height={`${below * ROW}px`}><td colspan="99"></td></tr>{/if}
      {#if open.total !== null}<tr class="new" ondragover={event => overRow(event, null)} ondrop={event => dropRow(event, null)}>
        <td class="name">{#if isAdding}<NewRow {open} onclose={() => (isAdding = false)} />{:else if !readOnly}<button type="button" onclick={addRow}><Icon name="plus" size={14} />New</button>{/if}</td>
        {#each open.columns as field (field.id)}{@const sum = isNumber(field) ? open.sums[field.id] : undefined}<td class="sum">{#if sum !== undefined}<span title={`All ${open.total} together`}>{sayNumber(field.type, sum)}</span>{/if}</td>{/each}
        {#if !readOnly}<td></td>{/if}<td class="rest"></td>
      </tr>{/if}
    </tbody>
  </table>
</div>

{#snippet edge(field: Column["field_id"], from: number)}
  {#if !readOnly}<!-- svelte-ignore a11y_no_static_element_interactions --><div class={["edge", { widening: widening?.field === field }]} title="Drag to change the width" draggable="true" ondragstart={event => { event.preventDefault(); event.stopPropagation(); }} onpointerdown={event => widen(event, field, from)} ondblclick={() => { if (open.view?.widths[field] !== undefined) open.setWidth(field, null); }}></div>{/if}
{/snippet}

<style>
  /* A page with room beside its text gives it, so that a wide table runs to the edge. */
  .scroll { overflow-x:auto; margin:0 calc(-1 * var(--list-bleed, 0px)) 0 -28px; padding:0 var(--list-bleed, 0px) 4px 0; scrollbar-width:thin; }
  table { width:100%; border-collapse:separate; border-spacing:0; table-layout:fixed; }
  th, td { box-sizing:border-box; height:37px; padding:2px; font-weight:400; text-align:start; }
  td { border-top:1px solid var(--border-color); }
  th { position:relative; height:32px; }
  .head { display:flex; align-items:center; gap:5px; width:100%; height:28px; padding:0 10px; border:0; border-radius:var(--radius-md); background:none; color:var(--tone-secondary); font:500 var(--type-small)/18px var(--font-ui); white-space:nowrap; cursor:pointer; }
  .head:focus-visible { outline-offset:-2px; }
  .head:disabled { cursor:default; }
  .head span { overflow:hidden; text-overflow:ellipsis; }
  .head[aria-expanded="true"] { color:var(--tone-strong); }
  .number .head { justify-content:flex-end; }
  .before::before, .after::after { content:""; position:absolute; z-index:1; top:2px; bottom:2px; left:-1px; width:2px; border-radius:2px; background:var(--accent-bright); }
  .after::after { left:auto; right:-1px; }
  .edge { position:absolute; z-index:3; top:4px; bottom:4px; right:-4px; width:8px; cursor:col-resize; touch-action:none; }
  .edge::after { content:""; position:absolute; inset:0 3px; border-radius:2px; background:var(--border-hover); opacity:0; transition:opacity var(--motion-base) var(--motion-ease); }
  .edge:hover::after, .widening::after { opacity:1; }
  .key { display:grid; place-items:center; width:28px; height:28px; padding:0; border:0; border-radius:var(--radius-md); background:none; color:var(--tone-secondary); cursor:pointer; }
  /* The name stays in sight. The box to choose a row stands left of it, outside the lines. */
  .name { position:sticky; z-index:2; left:0; padding-left:28px; background:var(--surface-1); }
  td.name { border-top:0; background:linear-gradient(var(--border-color), var(--border-color)) 28px 0 / 100% 1px no-repeat var(--surface-1); }
  .name .head { margin-left:-10px; width:calc(100% + 10px); }
  .name a { display:inline-flex; align-items:center; gap:7px; max-width:100%; height:28px; padding-right:8px; box-sizing:border-box; color:var(--tone-strong); font:500 var(--type-row)/20px var(--font-ui); text-decoration:none; vertical-align:middle; }
  .name a :global(svg) { flex:none; color:var(--tone-tertiary); }
  .name a span { overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
  .name a:hover span { text-decoration:underline; text-decoration-color:var(--tone-tertiary); text-underline-offset:.2em; }
  .name:has(b) a { max-width:calc(100% - 22px); }
  b { display:inline-grid; place-items:center; width:16px; height:16px; border-radius:50%; background:var(--accent-bright); color:var(--surface-1); font:600 11px/16px var(--font-ui); vertical-align:middle; }
  .tick { position:absolute; z-index:1; left:4px; top:7px; display:grid; place-items:center; width:22px; height:24px; padding:0; border:0; background:none; opacity:0; cursor:pointer; }
  tr:hover .tick, .picking .tick, .tick:focus-visible { opacity:1; }
  @media (pointer: coarse) { .tick { opacity:1; } }
  .tick i { display:grid; place-items:center; box-sizing:border-box; width:15px; height:15px; border:1.5px solid var(--tone-tertiary); border-radius:var(--radius-sm); color:var(--button-primary-ink); }
  .chosen .tick i { border-color:transparent; background:var(--button-primary-fill); }
  .chosen td:not(.rest, .name) { background-color:var(--state-step); }
  .over td { box-shadow:inset 0 2px var(--accent-bright); }
  .last td { box-shadow:inset 0 -2px var(--accent-bright); }
  .rest { padding:0; }
  td.rest { border-top-color:transparent; }
  .space td { height:auto; padding:0; border:0; }
  .new button { display:flex; align-items:center; gap:7px; height:30px; padding:0 10px 0 0; border:0; background:none; color:var(--tone-tertiary); font:450 var(--type-row)/20px var(--font-ui); cursor:pointer; }
  .new button:hover { color:var(--tone-strong); }
  .sum { padding:2px 12px; overflow:hidden; color:var(--tone-tertiary); font:450 var(--type-small)/20px var(--font-ui); font-variant-numeric:tabular-nums; text-align:end; text-overflow:ellipsis; white-space:nowrap; }
</style>

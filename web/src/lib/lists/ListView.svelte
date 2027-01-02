<script lang="ts">
  import type { VirtualElement } from "@floating-ui/dom";
  import { flip } from "svelte/animate";
  import { fade, slide } from "svelte/transition";
  import type { Filter, RowSource } from "../../../../server/shared/notebook.ts";
  import ErrorLine from "../../components/ErrorLine.svelte";
  import { createDateSettings } from "../dates/dateSettings.svelte";
  import { TIMINGS } from "../motion/timings";
  import AddField from "./AddField.svelte";
  import type { ListsHost } from "./contracts";
  import FieldMenu, { type FieldStep } from "./FieldMenu.svelte";
  import { lookOf } from "./fieldTypes";
  import FilterCard from "./FilterCard.svelte";
  import Icon from "./Icon.svelte";
  import ListTable from "./ListTable.svelte";
  import Menu, { type MenuRow } from "./Menu.svelte";
  import { NAME_FIELD, OpenList } from "./openList.svelte";
  import RowMenu from "./RowMenu.svelte";
  import { sayFilter } from "./sayFilter";

  let { of, place, size, host, readOnly = false, ontakeoff }: {
    /** Key the component by it. */
    of: RowSource;
    /** Where it stands, such as the id of the page. Each place remembers the last view of each person. */
    place: string;
    /** `whole` is the list on its own page, under its name. `in_text` stands in the text of a page, with its name and the first rows. */
    size: "whole" | "in_text";
    host: ListsHost;
    /** In the Bin, or an older version. */
    readOnly?: boolean;
    /** Takes it off the page where it stands. */
    ontakeoff?: () => void;
  } = $props();

  const open = new OpenList(() => ({ of, place, host }));
  const settings = createDateSettings();
  const ALL_IN_TEXT = 12, FIRST_IN_TEXT = 10;
  const still = matchMedia("(prefers-reduced-motion: reduce)").matches;
  const MOVE = still ? 0 : TIMINGS.move.duration * 1000, STATE = still ? 0 : TIMINGS.state.duration * 1000;

  let box = $state<HTMLElement>();
  let table = $state<ListTable>();
  let width = $state(900);
  let showsAll = $state(false);
  const whole = $derived(size === "whole");
  /** Filter, Sort and Fields then stand in "…". */
  const isSlim = $derived(!whole || width < 360 + 34 * open.views.length);
  const most = $derived(whole || showsAll || (open.total ?? 0) <= ALL_IN_TEXT ? null : FIRST_IN_TEXT);

  // ---- Chosen rows ----
  let chosen = $state.raw<readonly string[]>([]);
  // A row that a filter hides must not go along into the Bin.
  const shownBy = $derived(JSON.stringify([open.view?.id, open.filters]));
  $effect(() => { void shownBy; chosen = []; });

  // ---- Menus. What they are about stays while they fade out. ----
  type BarMenu = "views" | "view" | "new" | "filter" | "sort" | "fields" | "more";
  let barAt = $state.raw<HTMLElement>();
  let bar = $state<BarMenu | null>(null);
  const press = (menu: BarMenu) => (event: MouseEvent & { currentTarget: HTMLElement }) => { barAt = event.currentTarget; bar = bar === menu ? null : menu; };
  /** The focus goes back to what opened the menu. */
  const back = (at: Element | VirtualElement | undefined, to: boolean) => { if (to && at instanceof HTMLElement) queueMicrotask(() => at.focus({ preventScroll: true })); };
  const closeBar = (to: boolean) => { bar = null; back(barAt, to); };

  let fieldAt = $state.raw<HTMLElement>();
  let fieldId = $state("");
  let fieldStep = $state<FieldStep | null>(null);
  const openField = (id: string, at: HTMLElement, step: FieldStep) => { fieldId = id; fieldAt = at; fieldStep = step; };
  let addAt = $state.raw<HTMLElement>();
  let isAdding = $state(false);

  let rowAt = $state.raw<Element | VirtualElement>();
  let rowPages = $state.raw<readonly string[]>([]);
  let isRowMenu = $state(false);
  const pointAt = ({ clientX, clientY }: MouseEvent): VirtualElement => ({ getBoundingClientRect: () => new DOMRect(clientX, clientY, 0, 0) });

  // ---- Filters ----
  let filterAt = $state.raw<HTMLElement>();
  let filterField = $state<string | null>(null);
  const filterOf = (id: string): Filter => open.filters.find(({ field_id }) => field_id === id) ?? { field_id: id, test: null, or_empty: false };
  /** Its words in the row of filters come first, because the card stands at them. */
  function openFilter(id: string): void {
    open.draft = filterOf(id);
    filterField = id;
  }
  const chip = (id: string) => (node: HTMLElement) => { if (filterField === id) filterAt = node; };
  function closeFilter(): void { filterField = null; filterAt = undefined; open.keepDraft(); }

  let nudged = $state(false);
  function nudge(): void { nudged = true; setTimeout(() => (nudged = false), 700); }

  // ---- Rows of the menus ----
  const shownFields = $derived([NAME_FIELD, ...open.columns]);
  const iconOf = (id: string) => (id === NAME_FIELD.id ? "everywhere" : lookOf(open.field(id)!).icon);
  const newViews = $derived<MenuRow[]>([{ name: "Table", icon: "list", run: () => { open.addView({ name: "Table", shows: "table", by: null, sort: null, filters: [], widths: {} }); } }]);
  const viewRows = $derived<MenuRow[]>([
    { name: "Copy this view", icon: "copy", run: () => open.copyView() },
    ...(open.views.length > 1 ? [{ name: "Delete this view", icon: "bin" as const, danger: true, run: () => open.deleteView() }] : [])
  ]);
  const pickRows = $derived<MenuRow[]>([
    ...open.views.map(({ id, name }): MenuRow => ({ name: name || "Table", icon: "list", checked: id === open.view?.id, run: () => open.show(id) })),
    ...(readOnly ? [] : newViews.map((row, index): MenuRow => ({ ...row, name: `New ${row.name.toLowerCase()}`, icon: "plus", newGroup: !index })))
  ]);
  const filterRows = $derived(shownFields.map(({ id, name }): MenuRow => ({ name, icon: iconOf(id), checked: open.filters.some(({ field_id }) => field_id === id), run: () => openFilter(id) })));
  const sortRows = $derived.by((): MenuRow[] => {
    const { sort } = open;
    return [
      ...shownFields.map(({ id, name }): MenuRow => {
        const isOn = sort?.field_id === id, down = isOn && !sort!.down;
        return { name, icon: isOn ? (sort!.down ? "sortDown" : "sortUp") : iconOf(id), line: isOn ? (sort!.down ? "Down" : "Up") : "", run: () => open.sortBy({ field_id: id, down }) };
      }),
      ...(sort ? [{ name: "Stop sorting", icon: "close" as const, newGroup: true, run: () => open.sortBy(null) }] : [])
    ];
  });
  const fieldRows = $derived.by((): MenuRow[] => {
    const hidden = open.fields.filter(({ id, deleted }) => !deleted && !open.isShown(id));
    const row = (shows: boolean) => ({ id, name, type }: (typeof hidden)[number]): MenuRow => ({ name, icon: lookOf({ type }).icon, shows, stays: true, run: () => (shows ? open.hideField(id) : open.showField(id)) });
    return [
      ...open.columns.map(row(true)), ...hidden.map(row(false)),
      ...open.fields.filter(({ deleted }) => deleted).map((field, index): MenuRow => ({ name: field.name, icon: lookOf(field).icon, line: "Put back", newGroup: index ? false : "Deleted", run: () => open.putBackField(field) })),
      { name: "Add a field", icon: "plus", newGroup: true, run: () => { addAt = barAt; isAdding = true; } }
    ];
  });
  const moreRows = $derived.by((): MenuRow[] => {
    const tool = (name: string, icon: "filter" | "sortUp" | "fields", menu: BarMenu): MenuRow => ({ name, icon, run: () => (bar = menu) });
    return [
      ...(isSlim ? [tool("Filter", "filter", "filter"), tool("Sort", "sortUp", "sort"), tool("Fields", "fields", "fields")] : []),
      { name: "Copy this list", icon: "copy", newGroup: isSlim, run: () => open.copyList() },
      ...(ontakeoff ? [{ name: "Take off this page", icon: "takeOut" as const, line: "The list stays", newGroup: true, run: ontakeoff }]
        : of.kind === "list" ? [{ name: "Move to the Bin", icon: "bin" as const, danger: true, line: "Its pages stay", newGroup: true, run: () => void open.toTheBin("list", [of.id]) }] : [])
    ];
  });

  // ---- The order of the views ----
  let dragged = $state<string | null>(null);
  let order = $state.raw<readonly string[] | null>(null);
  const tabs = $derived(order ? order.flatMap((id) => open.views.find((view) => view.id === id) ?? []) : open.views);
  function overView(event: DragEvent, id: string): void {
    if (!dragged) return;
    event.preventDefault();
    if (id === dragged) return;
    const ids = tabs.map((view) => view.id), to = ids.indexOf(id);
    order = ids.filter((one) => one !== dragged).toSpliced(to, 0, dragged);
  }
  function dropView(): void {
    const ids = order, id = dragged;
    dragged = order = null;
    if (ids && id && ids.some((one, index) => one !== open.views[index]?.id)) open.moveView(id, ids[ids.indexOf(id) + 1] ?? null);
  }
  /** Enter under the name of a new list starts its first row. */
  function nameKeys(event: KeyboardEvent & { currentTarget: HTMLInputElement }): void {
    if (event.key === "Enter" && !event.isComposing) { event.preventDefault(); event.currentTarget.blur(); table?.addRow(); }
    else if (event.key === "Escape") { event.currentTarget.value = open.list?.name ?? ""; event.currentTarget.blur(); }
  }
</script>

{#if open.list === null}<p class="quiet">This list is gone.</p>
{:else if open.list && open.view}
  <section class={["list", { whole }]} aria-label={open.name} bind:this={box} bind:clientWidth={width}>
    <div class={["bar", { busy: bar || open.sort || open.filters.length || chosen.length }]}>
      {#if whole}
        <div class="views" role="tablist" aria-label="Views">
          {#each tabs as view (view.id)}
            {@const isOn = view.id === open.view.id}
            <button type="button" class="view" role="tab" aria-selected={isOn} aria-label={view.name} title={isOn ? undefined : view.name} class:held={isOn && bar === "view"} draggable={!readOnly} animate:flip={{ duration: MOVE }}
              ondragstart={event => { dragged = view.id; event.dataTransfer!.effectAllowed = "move"; event.dataTransfer!.setData("text/plain", view.name); }} ondragover={event => overView(event, view.id)} ondrop={event => event.preventDefault()} ondragend={dropView}
              onclick={event => { if (!isOn) open.show(view.id); else if (!readOnly) press("view")(event); }}
              oncontextmenu={event => { event.preventDefault(); open.show(view.id); if (!readOnly) { barAt = event.currentTarget; bar = "view"; } }}><Icon name="list" size={14} /><span>{view.name}</span>{#if isOn && !readOnly}<Icon name="down" size={11} />{/if}</button>
          {/each}
          {#if !readOnly}<button type="button" class="key list-key" aria-label="New view" title="New view" aria-haspopup="menu" aria-expanded={bar === "new"} onclick={press("new")}><Icon name="plus" /></button>{/if}
        </div>
      {:else}
        {#if of.kind === "list"}<input class="title" placeholder="Name this list" aria-label="Name of the list" readonly={readOnly} value={open.list.name} onkeydown={nameKeys} onblur={event => open.nameList(event.currentTarget.value.trim())}>{:else}<span class="title">{open.name}</span>{/if}
        <button type="button" class="pick" aria-label={`View: ${open.view.name}`} aria-haspopup="menu" aria-expanded={bar === "views"} onclick={press("views")}>{open.view.name}</button>
      {/if}
      <span class="grow"></span>
      {#if chosen.length}
        <div class="tools" in:fade={{ duration: STATE }}>
          <span class="count" role="status">{chosen.length} selected</span>
          <button type="button" class="key list-key" aria-label="These pages" title="These pages" aria-haspopup="menu" aria-expanded={isRowMenu} onclick={event => { rowPages = chosen; rowAt = event.currentTarget; isRowMenu = !isRowMenu; }}><Icon name="more" /></button>
          <button type="button" class="key list-key" aria-label="Select nothing" title="Select nothing" onclick={() => (chosen = [])}><Icon name="close" /></button>
        </div>
      {:else if !readOnly}
        <div class="tools">
          {#if !isSlim}
            <button type="button" class="tool list-key" class:set={open.filters.length} aria-haspopup="menu" aria-expanded={bar === "filter"} onclick={press("filter")}>Filter</button>
            <button type="button" class="tool list-key" class:set={open.sort} aria-haspopup="menu" aria-expanded={bar === "sort"} onclick={press("sort")}>Sort</button>
            <button type="button" class="tool list-key" aria-haspopup="menu" aria-expanded={bar === "fields"} onclick={press("fields")}>Fields</button>
          {/if}
          <button type="button" class="key list-key" aria-label="This list" title="This list" aria-haspopup="menu" aria-expanded={bar === "more"} onclick={press("more")}><Icon name="more" /></button>
        </div>
      {/if}
      {#if !whole}<button type="button" class="key list-key" aria-label={`Open ${open.name}`} title="Open" onclick={() => host.open({ ...of, part: null })}><Icon name="open" /></button>{/if}
    </div>

    {#if open.sort || open.filters.length}
      <div class="chips" transition:slide={{ duration: STATE }}>
        {#if open.sort}{@const sort = open.sort}
          <span class="chip" class:nudged><button type="button" class="what" title="Turn around" disabled={readOnly} onclick={() => open.sortBy({ ...sort, down: !sort.down })}><Icon name={sort.down ? "sortDown" : "sortUp"} size={12} />{open.field(sort.field_id)?.name}</button>{#if !readOnly}<button type="button" class="x" aria-label="Stop sorting" onclick={() => open.sortBy(null)}><Icon name="close" size={11} /></button>{/if}</span>
        {/if}
        {#each open.filters as filter (filter.field_id)}{@const field = open.field(filter.field_id)}
          {#if field}<span class="chip"><button type="button" class="what" disabled={readOnly} aria-haspopup="dialog" aria-expanded={filterField === field.id} {@attach chip(field.id)} onclick={event => { if (filterField === field.id) closeFilter(); else { openFilter(field.id); filterAt = event.currentTarget; } }}><b>{field.name}</b><span>{sayFilter(field, filter, host.nameOf, settings.now.day)}</span></button>{#if !readOnly}<button type="button" class="x" aria-label={`Remove the filter ${field.name}`} onclick={() => open.setFilters(open.filters.filter(one => one !== filter))}><Icon name="close" size={11} /></button>{/if}</span>{/if}
        {/each}
      </div>
    {/if}

    <ListTable bind:this={table} {open} {most} {readOnly} bind:chosen isField={({ id }) => fieldStep !== null && fieldId === id} onsorted={nudge}
      onfield={({ id }, at) => { if (fieldStep && fieldId === id) fieldStep = null; else openField(id, at, "menu"); }}
      onadd={at => { addAt = at; isAdding = !isAdding; }}
      onrow={(row, event) => { event.preventDefault(); rowPages = chosen.includes(row.page_id) ? chosen : [row.page_id]; rowAt = pointAt(event); isRowMenu = !readOnly; }} />

    {#if most !== null}<button type="button" class="quiet" onclick={() => (showsAll = true)}>Show all {open.total}</button>{/if}
    {#if open.leftOut && open.filters.length}<button type="button" class="quiet" disabled={readOnly} onclick={() => open.setFilters([])}>{open.leftOut} {open.leftOut === 1 ? "does" : "do"} not fit the filter. Show all</button>{/if}
    {#if open.problem}<p class="quiet problem" role="status" transition:fade={{ duration: STATE }}>{open.problem}</p>{/if}
    {#if open.error}<ErrorLine error={open.error} />{/if}
  </section>
{:else if open.error}<ErrorLine error={open.error} />{/if}

{#if bar && barAt && open.view}
  {#if bar === "view"}<Menu at={barAt} label="This view" width={230} rows={viewRows} names={{ label: "Name of the view", name: open.view.name, take: name => open.nameView(name) }} onclose={closeBar} />
  {:else if bar === "new"}<Menu at={barAt} label="New view" width={180} rows={newViews} onclose={closeBar} />
  {:else if bar === "views"}<Menu at={barAt} label="Views" width={220} rows={pickRows} onclose={closeBar} />
  {:else if bar === "filter"}<Menu at={barAt} placement="bottom-end" label="Filter" width={220} rows={filterRows} onclose={closeBar} />
  {:else if bar === "sort"}<Menu at={barAt} placement="bottom-end" label="Sort" width={220} rows={sortRows} onclose={closeBar} />
  {:else if bar === "fields"}<Menu at={barAt} placement="bottom-end" label="Fields" width={250} rows={fieldRows} onclose={closeBar} />
  {:else}<Menu at={barAt} placement="bottom-end" label="This list" width={250} rows={moreRows} onclose={closeBar} />{/if}
{/if}
{#if fieldStep && fieldAt && open.field(fieldId)}
  <FieldMenu at={fieldAt} {open} field={open.field(fieldId)!} step={fieldStep} go={step => (fieldStep = step)} onfilter={() => openFilter(fieldId)} onclose={to => { fieldStep = null; back(fieldAt, to); }} />
{/if}
{#if isAdding && addAt}
  <AddField at={addAt} {open} onclose={to => { isAdding = false; back(addAt, to); }} onadd={(id, type) => { if (type.is === "link" || type.is === "money") openField(id, addAt!, type.is === "link" ? "links" : "currency"); }} />
{/if}
{#if filterField && filterAt && open.field(filterField)}
  {#key filterField}<FilterCard at={filterAt} field={open.field(filterField)!} filter={filterOf(filterField)} {host} onchange={filter => (open.draft = filter)} onclose={closeFilter} />{/key}
{/if}
{#if isRowMenu && rowAt}<RowMenu at={rowAt} {open} pages={rowPages} ondone={() => (chosen = [])} onclose={to => { isRowMenu = false; back(rowAt, to); }} />{/if}

<style>
  .list { position:relative; }
  .bar { display:flex; align-items:center; gap:var(--space-2); min-height:30px; margin-bottom:var(--space-3); }
  .grow { flex:1; }
  .title { flex:0 1 auto; field-sizing:content; min-width:20px; max-width:50%; padding:4px 0; border:0; outline:0; background:none; color:var(--tone-strong); font:600 var(--type-page-section)/20px var(--font-ui); text-overflow:ellipsis; }
  .title::placeholder { color:var(--tone-faint-words); }
  .views { display:flex; align-items:center; gap:2px; min-width:0; margin-left:-9px; overflow:auto clip; overflow-clip-margin:4px; scrollbar-width:none; }
  .view { flex:none; display:flex; align-items:center; gap:6px; height:30px; padding:0 10px; border:0; border-radius:var(--radius-md); background:none; color:var(--tone-secondary); font:450 var(--type-row)/18px var(--font-ui); white-space:nowrap; cursor:pointer; }
  .view:hover { color:var(--tone-strong); }
  .view[aria-selected="true"] { background:var(--segment-selected-fill); color:var(--tone-strong); }
  .view.held { background:var(--key-held); }
  .view span { overflow:hidden; max-width:220px; text-overflow:ellipsis; }
  .view :global(svg:last-child:not(:first-child)) { margin:0 -2px; color:var(--tone-tertiary); }
  .tools { flex:none; display:flex; align-items:center; gap:1px; transition:opacity var(--motion-base) var(--motion-ease); }
  .whole .tools { margin-right:-6px; }
  /* In the text of a page, the tools come with the pointer. */
  @media (hover: hover) { .list:not(.whole) .tools { opacity:0; } .list:not(.whole):is(:hover, :focus-within) .tools, .list .busy .tools { opacity:1; } }
  .tool, .pick { height:28px; padding:0 9px; border:0; border-radius:var(--radius-md); background:none; color:var(--tone-secondary); font:450 var(--type-row)/18px var(--font-ui); white-space:nowrap; cursor:pointer; }
  .tool.set { color:var(--tone-strong); }
  .pick { margin-left:-2px; padding:0 6px; color:var(--tone-tertiary); }
  .key { display:grid; place-items:center; width:28px; height:28px; padding:0; border:0; border-radius:var(--radius-md); background:none; color:var(--tone-secondary); cursor:pointer; }
  .list:not(.whole) > .bar > .key { margin:0 -5px 0 -4px; }
  .count { margin-right:8px; color:var(--tone-tertiary); font:450 var(--type-row)/18px var(--font-ui); }
  .chips { display:flex; flex-wrap:wrap; gap:6px; margin:-4px 0 var(--space-3); }
  .chip { display:flex; align-items:center; height:26px; border-radius:999px; background:var(--state-step); color:var(--tone-primary); font:450 var(--type-small)/18px var(--font-ui); }
  .chip button { border:0; background:none; color:inherit; font:inherit; cursor:pointer; }
  .chip .what { display:flex; align-items:center; gap:6px; max-width:300px; height:100%; padding:0 4px 0 11px; white-space:nowrap; }
  .chip .what:last-child { padding-right:11px; }
  .chip .what span { overflow:hidden; text-overflow:ellipsis; }
  .chip b { font-weight:450; color:var(--tone-tertiary); }
  .chip .x { display:grid; place-items:center; width:22px; height:100%; margin-right:3px; padding:0; color:var(--tone-tertiary); }
  .chip .x:hover { color:var(--tone-strong); }
  .nudged { animation:nudge .6s var(--motion-ease); }
  @keyframes nudge { 25%, 75% { box-shadow:0 0 0 2px var(--tone-secondary); } 50% { box-shadow:none; } }
  .quiet { display:block; margin:10px 0 0; padding:0; border:0; background:none; color:var(--tone-tertiary); font:450 var(--type-small)/20px var(--font-ui); text-align:start; }
  button.quiet:enabled { cursor:pointer; }
  button.quiet:enabled:hover { color:var(--tone-strong); }
  .problem { color:var(--tone-primary); }
</style>

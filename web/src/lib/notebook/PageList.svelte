<script lang="ts">
  /* The list of pages that comes up out of the dock. */
  import { untrack } from "svelte";
  import ErrorLine from "../../components/ErrorLine.svelte";
  import PageActionsMenu from "../../components/pageHeader/PageActionsMenu.svelte";
  import type { List, NewList, PlaceInTree } from "../../../../server/shared/notebook";
  import { createQuery } from "../createQuery";
  import { runShortcut } from "../keyboard/layer.svelte";
  import { shortcutAttributes, shortcutCaps } from "../keyboard/shortcuts";
  import type { PageMenuEntry } from "../pageHeader/contracts";
  import { linkEntries } from "../linkEntries";
  import { goBy, stepAt } from "../pageMove/steps";
  import { chooseInSidebar, phonePlace, replacePage } from "../pageMove/travel.svelte";
  import { visit } from "../pageMove/visit";
  import { address_of, openEntries, read_address } from "../things";
  import { addToList, allOf, isForPeople, makeList, makePage, movePage, moveToBin, notInTheAnswer, putLabelOn, saveAsPageOfItsOwn, stoppedAt, throwAway } from "./changes.svelte";
  import { folds } from "./folds.svelte";
  import Icon from "./Icon.svelte";
  import { FIRST_LABELS } from "./invented.svelte";
  import { forgetPlaceInNotebook, labelAddress, NOTEBOOK } from "./place";
  import { NO_NAME, overviewQuery, treeQuery } from "./queries";
  import Row from "./Row.svelte";
  import { treeOf, whyStopped, type ShownPage } from "./tree";

  let { place }: { place: string } = $props();
  const here = $derived(read_address(place));
  const pageHere = $derived(here?.kind === "page" ? here.id : null);

  // ---- What stands in the list ----
  const overview = createQuery(() => overviewQuery());
  /** Pages with others inside, as far as they show. Theirs come along, so a fold opens at once. */
  let asked = $state.raw<readonly string[]>([]);
  const answer = createQuery(() => treeQuery({ open: asked, down_to: pageHere }));
  const tree = $derived(treeOf(answer.data ?? { pages: [] }, notInTheAnswer("page")));
  const isOpen = (page: ShownPage): boolean => folds[page.id] ?? (pageHere !== null && tree.isIn(pageHere, page.id));
  $effect(() => {
    const shown: string[] = [];
    const walk = (parent: string | null): void => {
      for (const page of tree.inside(parent)) if (page.has_pages_inside) { shown.push(page.id); if (isOpen(page)) walk(page.id); }
    };
    walk(null);
    shown.sort();
    if (shown.join() !== untrack(() => asked.join())) asked = shown;
  });

  type ShownList = Pick<List, "id" | "name" | "new_pages_get"> & { problem: string | null };
  const lists = $derived.by(() => {
    const all: ShownList[] = (overview.data?.lists ?? []).map((list) => ({ ...list, problem: null }));
    return notInTheAnswer("list").reduce((shown, one) => {
      const { about: [about], wants } = one.change;
      const id = about!.id!;
      if (about!.field === "bin") return one.state.is === "stopped" ? shown : shown.filter((list) => list.id !== id);
      if (about!.field !== null || shown.some((list) => list.id === id)) return shown;
      const { name, new_pages_get } = wants as NewList;
      return [...shown, { id, name, new_pages_get, problem: whyStopped(one) }];
    }, all);
  });
  const labels = $derived(overview.data?.labels ?? []);
  const people = $derived({ labels: labels.filter(({ id }) => isForPeople(id)), lists: lists.filter((list) => isForPeople(list.new_pages_get)) });
  const groups = $derived([
    // A person can delete the label of people, and a list can outlive it. No new list gets a label that is gone.
    ...overview.data === undefined || people.labels.length || people.lists.length
      ? [{ ...people, name: "People", add: people.labels.length ? "New list of people" : null, gets: FIRST_LABELS.person as string | null }] : [],
    { name: "Lists", add: "New list", gets: null, labels: labels.filter(({ id }) => !isForPeople(id)), lists: lists.filter((list) => !isForPeople(list.new_pages_get)) },
  ]);
  const iconOf = (labelId: string | null, none: string): string => labels.find(({ id }) => id === labelId)?.icon ?? none;
  const nothingYet = $derived(overview.data !== undefined && answer.data !== undefined && !lists.length && tree.inside(null).length < 2);

  const pageThing = (id: string) => ({ kind: "page", id }) as const;

  // ---- What a person does ----
  function go(hash: string): void { if (phonePlace.layer === "sidebar") chooseInSidebar(hash); else visit(hash); }
  const firstPage = (): string | null => tree.inside(null).find((page) => page.refused === null)?.id ?? null;
  function newPage(): void { go(address_of({ kind: "page", id: makePage({ parent_id: null, before: firstPage() }) })); }
  function newPageInside(parent: string): void {
    folds[parent] = true;
    go(address_of({ kind: "page", id: makePage({ parent_id: parent, before: null }) }));
  }

  let landed = $state("");
  let landing: ReturnType<typeof setTimeout> | undefined;
  const LANDED_MS = 1600;
  /** Says at its own place where something went. */
  function land(id: string): void { landed = id; clearTimeout(landing); landing = setTimeout(() => { landed = ""; }, LANDED_MS); }

  /** Shows what was open before a thing that is gone now. */
  function leave(thing: { kind: "page" | "list"; id: string }): void {
    forgetPlaceInNotebook(thing);
    const open = here && (here.kind === thing.kind && here.id === thing.id || thing.kind === "page" && here.kind === "page" && tree.isIn(here.id, thing.id));
    if (!open) return;
    if (stepAt(-1)?.hash?.startsWith(NOTEBOOK)) goBy(-1); else replacePage(NOTEBOOK);
  }
  function bin(thing: { kind: "page" | "list"; id: string }): void { leave(thing); moveToBin(thing); }

  // ---- Right click ----
  let menu = $state.raw<{ at: { x: number; y: number }; row: HTMLElement; groups: PageMenuEntry[][] } | null>(null);
  let copyError = $state<Error | null>(null);
  const links = (thing: Parameters<typeof openEntries>[0]): PageMenuEntry[] => openEntries(thing, null, (failed) => { copyError = failed; });
  function pageMenu(page: ShownPage): PageMenuEntry[][] {
    if (page.refused !== null) return [[
      { id: "save", label: "Save as a page of its own", run: () => {
        const facts = (overview.data?.facts ?? []).map(({ id }) => id);
        const id = saveAsPageOfItsOwn(page, facts, firstPage());
        forgetPlaceInNotebook(pageThing(page.id));
        if (pageHere === page.id) replacePage(address_of(pageThing(id)));
        land(id);
      } },
    ], [{ id: "throw-away", label: "Throw it away", destructive: true, confirm: "Throw it away for good", run: () => { leave(pageThing(page.id)); throwAway(pageThing(page.id)); } }]];
    return [
      [{ id: "inside", label: "New page inside", run: () => newPageInside(page.id) }, ...links(pageThing(page.id))],
      [{ id: "bin", label: "Move to the Bin", destructive: true, run: () => bin(pageThing(page.id)) }],
    ];
  }

  function listMenu(list: ShownList): PageMenuEntry[][] {
    const thing = { kind: "list", id: list.id } as const;
    return list.problem !== null
      ? [[{ id: "throw-away", label: "Throw it away", destructive: true, run: () => { leave(thing); throwAway(thing); } }]]
      : [links(thing), [{ id: "bin", label: "Move to the Bin", value: "Its pages stay", destructive: true, run: () => bin(thing) }]];
  }
  const open = (groups: PageMenuEntry[][]) => (at: { x: number; y: number }, row: HTMLElement): void => { menu = { at, row, groups }; };

  // ---- Drag ----
  let dragged = $state.raw<ShownPage | null>(null);
  let target = $state.raw<{ id: string; way: "in" | "before" } | null>(null);
  const BEFORE_ZONE = 7;
  function dropped(event: DragEvent, run: (page: ShownPage) => void): void {
    if (!dragged) return;
    event.preventDefault();
    const page = dragged;
    dragged = target = null;
    run(page);
  }
  const start = (page: ShownPage) => (event: DragEvent): void => { dragged = page; event.dataTransfer!.effectAllowed = "copyMove"; };
  const drag = (id: string, over: (event: DragEvent, page: ShownPage) => "in" | "before" | null, put: (page: ShownPage, way: "in" | "before") => void) => ({
    over: (event: DragEvent): void => {
      if (!dragged) return;
      // A row that does not take the page does not give it to the list behind it either.
      event.stopPropagation();
      const way = over(event, dragged);
      if (way) event.preventDefault();
      if (target?.id !== id || target.way !== way) target = way && { id, way };
    },
    leave: (): void => { if (target?.id === id) target = null; },
    drop: (event: DragEvent): void => {
      if (dragged) event.stopPropagation();
      const way = target?.id === id ? target.way : null;
      if (way) dropped(event, (page) => put(page, way));
    },
    end: (): void => { dragged = target = null; },
  });
  const ontoPage = (to: ShownPage) => drag(to.id,
    (event, page) => page.id === to.id || to.refused !== null || tree.isIn(to.id, page.id) ? null
      : event.clientY < (event.currentTarget as HTMLElement).getBoundingClientRect().top + BEFORE_ZONE ? "before" : "in",
    (page, way) => {
      const at: PlaceInTree = way === "in" ? { parent_id: to.id, before: null } : { parent_id: to.parent_id, before: to.id };
      if (way === "in") folds[to.id] = true;
      movePage(page, at);
      land(way === "in" ? to.id : page.id);
    });
  /** The free space of the list and the heading "Pages" stand for the top. */
  const isTop = (event: DragEvent): boolean => event.target === event.currentTarget || (event.target as Element).closest("[data-top-of-pages]") !== null;
  const wayOf = (id: string) => target?.id === id ? target.way : null;
</script>

{#snippet head(name: string, add: string | null, run: () => void)}
  <h2>{name}{#if add}<button type="button" class="notebook-key" aria-label={add} title={add} onclick={run}><Icon name="plus" size={14} /></button>{/if}</h2>
{/snippet}
{#snippet stopped(id: string)}{#if stoppedAt.id === id}<p class="stopped" role="status">{stoppedAt.why}</p>{/if}{/snippet}
{#snippet pageRow(page: ShownPage, depth: number)}
  {@const inside = page.has_pages_inside}
  <Row href={address_of(pageThing(page.id))} icon={iconOf(page.label_id, "page")} name={page.name || NO_NAME.page} here={pageHere === page.id} {depth}
    open={inside ? isOpen(page) : undefined} landed={landed === page.id} drop={wayOf(page.id)} problem={page.refused}
    drag={{ ...ontoPage(page), start: page.order === null ? undefined : start(page) }}
    fold={() => { folds[page.id] = !isOpen(page); }} add={page.refused === null ? () => newPageInside(page.id) : undefined} menu={open(pageMenu(page))} />
  {@render stopped(page.id)}
  {#if inside && isOpen(page)}{#each tree.inside(page.id) as one (one.id)}{@render pageRow(one, depth + 1)}{/each}{/if}
{/snippet}

<div class="page-list" class:nothing-yet={nothingYet} data-page-list>
  <div class="tools">
    <button type="button" class="find" {...shortcutAttributes("commands")} onclick={() => runShortcut("commands")}><Icon name="find" /><span>Find</span><kbd>{shortcutCaps("commands").join(" ")}</kbd></button>
    <button type="button" class="new notebook-key" aria-label="New page" title="New page" onclick={newPage}><Icon name="plus" size={16} /></button>
  </div>
  <!-- A page that is dropped there goes to the end of the top. -->
  <div class="stage-drawer-scroll" role="tree" tabindex="-1" aria-label="Docs and files" ondragover={(event) => { if (dragged && isTop(event)) event.preventDefault(); }}
    ondrop={(event) => { if (isTop(event)) dropped(event, (page) => { movePage(page, { parent_id: null, before: null }); land(page.id); }); }}>
    {#if overview.error ?? answer.error}<ErrorLine error={overview.error ?? answer.error} />{/if}
    {#if copyError}<ErrorLine error={copyError} />{/if}
    {#each groups as group (group.name)}
      {@render head(group.name, group.add, () => go(address_of({ kind: "list", id: makeList(group.gets) })))}
      {#each group.labels as label (label.id)}
        <Row href={labelAddress(label.id)} icon={label.id === FIRST_LABELS.person ? "people" : label.icon} name={allOf(label)} here={place === labelAddress(label.id)}
          landed={landed === label.id} drop={wayOf(label.id)} drag={drag(label.id, () => "in", (page) => { putLabelOn(page, label.id); land(label.id); })}
          menu={open([linkEntries(labelAddress(label.id), (failed) => { copyError = failed; })])} />
      {/each}
      {#each group.lists as list (list.id)}
        <Row href={address_of({ kind: "list", id: list.id })} icon={group.gets ? "people" : "list"} name={list.name || NO_NAME.list} here={here?.kind === "list" && here.id === list.id}
          landed={landed === list.id} drop={wayOf(list.id)} problem={list.problem}
          drag={drag(list.id, () => list.problem === null ? "in" : null, (page) => { addToList(page.id, list.id); land(list.id); })} menu={open(listMenu(list))} />
        {@render stopped(list.id)}
      {/each}
    {/each}
    <div data-top-of-pages>{@render head("Pages", "New page", newPage)}</div>
    {#each tree.inside(null) as page (page.id)}{@render pageRow(page, 0)}{/each}
  </div>
</div>
<PageActionsMenu groups={menu?.groups ?? []} at={menu?.at ?? null} label="Page" onclose={(returnFocus) => { const row = menu?.row; menu = null; if (returnFocus) row?.focus(); }} />

<style>
  .page-list { display:flex; flex-direction:column; min-height:0; }
  .tools { flex:none; display:flex; align-items:center; gap:var(--space-1); }
  button { border:0; background:none; color:var(--tone-tertiary); font-family:inherit; cursor:pointer; }
  :is(.new, h2 button) { position:relative; }
  .find { flex:1; display:flex; align-items:center; gap:var(--space-2); height:32px; padding:0 9px 0 8px; border-radius:var(--radius-md); background:var(--surface-recessed); font-size:var(--type-row); text-align:start; }
  .find span { flex:1; }
  kbd { font-family:inherit; font-size:11px; font-weight:450; }
  .new { flex:none; display:grid; place-items:center; width:32px; height:32px; padding:0; border-radius:var(--radius-md); color:var(--tone-secondary); }
  .stage-drawer-scroll { padding-bottom:6px; outline:0; }
  h2 { display:flex; align-items:center; justify-content:space-between; height:20px; margin:12px 4px 2px 9px; color:var(--tone-tertiary); font-size:var(--type-small); font-weight:450; line-height:20px; }
  h2 button { display:grid; place-items:center; width:20px; height:20px; padding:0; border-radius:var(--radius-sm); opacity:0; }
  .stage-drawer-scroll:hover h2 button, .nothing-yet h2 button, h2 button:focus-visible { opacity:1; }
  :is(.find, .new, h2 button):hover { color:var(--tone-strong); }
  .stopped { margin:0 9px 4px 30px; color:var(--tone-tertiary); font-size:var(--type-small); }
  @media (hover:none) { h2 button { opacity:1; } }
</style>

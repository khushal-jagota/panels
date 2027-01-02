<script lang="ts">
  import type { VirtualElement } from "@floating-ui/dom";
  import { untrack } from "svelte";
  import { meaning_of } from "../../../../server/shared/field_types.ts";
  import type { Choice, Field, Meaning, ReadValue, Value } from "../../../../server/shared/notebook.ts";
  import type { ThingAddress } from "../../../../server/shared/thing_address.ts";
  import DateField from "../dates/DateField.svelte";
  import type { ListsHost } from "./contracts";
  import DateWords from "./DateWords.svelte";
  import Icon from "./Icon.svelte";
  import LinkMenu from "./LinkMenu.svelte";
  import Menu, { type MenuRow } from "./Menu.svelte";
  import Popover from "./Popover.svelte";
  import { sayDay, sayNumber } from "./sayValue";
  import { newChoice, ValueEdit, type Question } from "./valueEdit.svelte";

  let { pageId, field, value, host, label = field.name, place = "fact", readOnly = false }: {
    pageId: string;
    field: Field;
    /** As the home gives it. Nothing is an empty field. */
    value: ReadValue | undefined;
    host: ListsHost;
    /** For a screen reader, such as "Stage of Joey Tan". */
    label?: string;
    /** In a table, an empty place stays empty and numbers stand at the end. In a line, the name of the field stands before its value. */
    place?: "table" | "fact" | "line";
    readOnly?: boolean;
  } = $props();

  const COLOURS = ["sky", "ochre", "violet", "green", "magenta", "teal", "orange", "red"];
  const INPUT_MODES: Partial<Record<Field["type"]["is"], "decimal" | "email" | "tel">> = { number: "decimal", money: "decimal", mail: "email", phone: "tel" };
  const id = $props.id();

  let cell = $state<HTMLElement>();
  let button = $state<HTMLButtonElement>();
  let open = $state<"words" | "menu" | "question" | "link" | null>(null);
  /** What stands in the input, or in the field over the choices. */
  let words = $state("");
  // A menu still reads these two while it fades out, so a close does not clear them.
  let pointed = $state.raw<{ thing: ThingAddress; at: VirtualElement }>();
  let asked = $state.raw<Question>();

  const type = $derived(field.type);
  const hasMenu = $derived(["choice", "date", "link", "link_back"].includes(type.is));
  const edit = new ValueEdit(() => ({ pageId, field, value, send: host.send, say, edit: hasMenu || type.is === "check" ? null : startWith }));
  const choices = $derived(edit.mine?.choice ? [...field.choices, edit.mine.choice] : field.choices);
  const read = (one: Value | null): Meaning | null => !one ? null : one.is === "links" ? one : meaning_of(type, choices, one);
  const means = $derived(edit.mine ? read(edit.mine.wants) : value?.means ?? null);
  const choice = $derived(means?.is === "choice" ? choices.find(({ id }) => id === means.choice_id) : undefined);
  const links = $derived(means?.is === "links" ? means.to : []);
  const canChange = $derived(!readOnly && field.writer !== null && type.is !== "linked_date" && !(value && value.value === null));
  const isNumber = $derived(means?.is === "number");

  function say(one: Value | null): string {
    const meaning = read(one);
    if (!meaning) return "empty";
    if (meaning.is === "links") return meaning.to.map(host.nameOf).join(", ");
    if (meaning.is === "choice") return choices.find(({ id }) => id === meaning.choice_id)?.name ?? "";
    if (meaning.is === "number") return sayNumber(type, meaning.number);
    if (meaning.is === "day") return sayDay(type, meaning.day, "");
    if (meaning.is === "checked") return "checked";
    return meaning.is === "text" ? meaning.text : meaning.is === "does_not_fit" ? meaning.words : "";
  }

  function startWith(text: string): void { words = text; open = "words"; }
  function start(): void {
    if (edit.question) { asked = edit.question; open = open ? null : "question"; }
    else if (type.is === "check") edit.set(means?.is === "checked" ? null : { is: "checked" });
    else if (hasMenu) { words = ""; open = open ? null : "menu"; }
    else startWith(edit.value?.is === "written" ? edit.value.words : means?.is === "does_not_fit" ? means.words : means?.is === "text" ? means.text : "");
  }
  function close(back: boolean): void { open = null; if (back) queueMicrotask(() => button?.focus({ preventScroll: true })); }

  function take(back: boolean): void {
    if (open !== "words") return;
    const next = words.trim();
    close(back);
    edit.set(next ? { is: "written", words: next } : null);
  }
  function keys(event: KeyboardEvent): void {
    event.stopPropagation();
    if (event.key === "Enter" && !event.isComposing) { event.preventDefault(); take(true); }
    else if (event.key === "Escape") { event.preventDefault(); close(true); }
  }
  const selected = (input: HTMLInputElement) => { input.focus({ preventScroll: true }); input.select(); };

  // The writer asks at the value itself. A field that a person opened again stays open.
  $effect(() => {
    const question = edit.question;
    untrack(() => { if (question && open !== "words" && open !== "menu") { asked = question; open = "question"; } });
  });

  const choiceRows = $derived.by((): MenuRow[] => {
    const typed = words.trim();
    const fitting = choices.filter(({ name }) => name.toLowerCase().includes(typed.toLowerCase()));
    const rows: MenuRow[] = fitting.map((one) => ({ name: one.name, checked: one.id === choice?.id, run: () => edit.set({ is: "choice", choice_id: one.id }) }));
    if (typed && field.writer === "notebook" && !choices.some(({ name }) => name.toLowerCase() === typed.toLowerCase())) rows.push({ name: `Add “${typed}”`, icon: "plus", run: () => addChoice(typed) });
    if (means && !typed) rows.push({ name: "Clear", icon: "close", newGroup: true, run: () => edit.set(null) });
    return rows;
  });
  function addChoice(name: string): void {
    const added: Choice = { id: crypto.randomUUID(), name, colour: COLOURS[choices.length % COLOURS.length]!, ends_here: false, order: "" };
    edit.set({ is: "choice", choice_id: added.id }, [newChoice(field.id, added)], added);
  }

  const isSame = (one: ThingAddress) => (other: ThingAddress) => one.kind === other.kind && one.id === other.id && one.part === other.part;
  function takeOut(thing: ThingAddress): void {
    const left = links.filter((one) => !isSame(thing)(one));
    edit.set(left.length ? { is: "links", to: left } : null);
  }
  /** A right click on a link is for this one link. */
  function point(event: MouseEvent, thing: ThingAddress): void {
    event.preventDefault();
    event.stopPropagation();
    const spot = new DOMRect(event.clientX, event.clientY, 0, 0);
    open = "link";
    pointed = { thing, at: { getBoundingClientRect: () => spot } };
  }
  const pointedRows = ({ thing }: { thing: ThingAddress }): MenuRow[] => [
    { name: "Open", icon: "open", run: () => host.open(thing) },
    ...(canChange ? [{ name: `Take out ${host.nameOf(thing)}`, icon: "takeOut" as const, newGroup: true, run: () => takeOut(thing) }] : [])
  ];
</script>

<div class={["field-value", place, { held: open && open !== "link", number: place === "table" && isNumber, stopped: edit.question }]} bind:this={cell}>
  {#if open === "words"}
    <input aria-label={label} type="text" inputmode={INPUT_MODES[type.is]} autocomplete="off" spellcheck={type.is === "text"} bind:value={words} {@attach selected} onblur={() => take(false)} onkeydown={keys}>
  {:else}
    {#if canChange}
      <button type="button" aria-label={label} aria-describedby={id} aria-haspopup={hasMenu ? (type.is === "date" ? "dialog" : "menu") : undefined} aria-expanded={hasMenu ? open === "menu" : undefined}
        role={type.is === "check" ? "checkbox" : undefined} aria-checked={type.is === "check" ? means?.is === "checked" : undefined} bind:this={button} onclick={start}></button>
    {/if}
    {#if place === "line"}<span class="name">{field.name}</span>{/if}
    <span class="shown" {id}>
      {#if means?.is === "does_not_fit"}<span class="words odd" title="Does not fit this type">{means.words}</span>
      {:else if type.is === "check"}<span class="box" class:on={means}>{#if means}<Icon name="check" size={12} />{/if}</span>
      {:else if choice}<i style:background={`var(--chart-series-${choice.colour})`}></i><span class="words">{choice.name}</span>
      {:else if means?.is === "day" || means?.is === "moment"}<span class="words"><DateWords {type} {means} /></span>
      {:else if means?.is === "number"}<span class="words">{sayNumber(type, means.number)}</span>
      {:else if means?.is === "text"}<span class="words">{means.text}</span>
      {:else if links.length}
        {#each links as thing (`${thing.kind} ${thing.id} ${thing.part}`)}<!-- svelte-ignore a11y_no_static_element_interactions --><span class="link" oncontextmenu={event => point(event, thing)}><host.ThingLink {thing} /></span>{/each}
      {:else if place === "fact"}<span class="empty">Empty</span>{/if}
    </span>
  {/if}
</div>

{#if cell && open === "menu"}
  {#if type.is === "choice"}<Menu at={cell} {label} rows={choiceRows} finds="Find or add" bind:words onclose={close} />
  {:else if type.is === "date"}
    <Popover at={cell} role="dialog" {label} width={268} onclose={close}>
      <DateField value={means?.is === "day" ? { day: means.day, time: null } : null} onpick={({ day }) => { close(true); edit.set({ is: "written", words: day }); }} />
      {#if means}<div class="clear"><button type="button" class="disclosure-row" onclick={() => { close(true); edit.set(null); }}><Icon name="close" />Clear</button></div>{/if}
    </Popover>
  {:else if type.is === "link" || type.is === "link_back"}
    <LinkMenu at={cell} {label} {host} only={type.is === "link" ? type.only : { is: "list", list_id: type.list_id }} {links} onclose={close} ontakeout={takeOut}
      onadd={(thing, before) => edit.set({ is: "links", to: [...links, thing] }, before)} />
  {/if}
{:else if cell && open === "question" && asked}
  <Menu at={cell} label={`Question about ${label}`} width={280} isQuestion note={asked.words} rows={asked.answers.map(({ line, run }) => ({ name: line, run }))} onclose={close} />
{:else if open === "link" && pointed}
  <Menu at={pointed.at} label={host.nameOf(pointed.thing)} width={250} rows={pointedRows(pointed)} onclose={close} />
{/if}

<style>
  .field-value { position:relative; display:flex; align-items:center; gap:7px; box-sizing:border-box; width:100%; height:100%; min-height:32px; padding:0 10px; border-radius:var(--radius-md); color:var(--tone-primary); font:400 var(--type-row)/20px var(--font-ui); white-space:nowrap; }
  .line { width:auto; max-width:100%; }
  .field-value:has(> button):hover { background:var(--state-step); }
  .field-value.held, .field-value:has(> input) { background:var(--surface-recessed); box-shadow:inset 0 0 0 1px var(--border-hover); }
  .field-value.stopped { box-shadow:inset 0 0 0 1px var(--accent-bright); }
  /* The press for the whole value. A link stands over it, so that a press there opens the link. */
  .field-value > button { position:absolute; inset:0; padding:0; border:0; border-radius:inherit; background:none; cursor:text; }
  .field-value > button:is([aria-haspopup], [role="checkbox"]) { cursor:pointer; }
  .field-value > button:focus-visible { outline:1.5px solid var(--focus-ring); outline-offset:-1.5px; }
  input { box-sizing:border-box; width:100%; height:100%; padding:0; border:0; outline:0; background:none; color:inherit; font:inherit; }
  .line > input { width:130px; height:32px; }
  .name { flex:none; color:var(--tone-tertiary); font:450 var(--type-small)/20px var(--font-ui); pointer-events:none; }
  .shown { display:flex; align-items:center; gap:7px; min-width:0; overflow:hidden; pointer-events:none; }
  .words { overflow:hidden; text-overflow:ellipsis; }
  .number { justify-content:flex-end; font-variant-numeric:tabular-nums; }
  .odd { color:var(--tone-tertiary); font-style:italic; }
  .empty { color:var(--tone-faint-words); }
  i { flex:none; width:8px; height:8px; border-radius:50%; }
  .box { display:grid; place-items:center; width:16px; height:16px; box-sizing:border-box; border:1.5px solid var(--tone-tertiary); border-radius:var(--radius-sm); }
  .box.on { border-color:transparent; background:var(--button-primary-fill); color:var(--button-primary-ink); }
  .link { position:relative; pointer-events:auto; }
  .table .link { flex:none; }
  /* On a page, links take as many lines as they need. */
  .field-value:not(.table):has(.link) { height:auto; padding-block:6px; }
  .field-value:not(.table) .shown:has(.link) { flex-wrap:wrap; gap:2px 11px; }
  .table .shown:has(.link) { gap:11px; }
  .clear { padding:0 10px 10px; }
  .clear button { display:flex; align-items:center; gap:9px; width:100%; min-height:32px; padding:6px 10px; border:0; border-radius:var(--radius-md); background:none; color:var(--tone-primary); font:450 var(--type-small)/20px var(--font-ui); text-align:start; cursor:pointer; }
  .clear :global(svg) { color:var(--tone-tertiary); }
</style>

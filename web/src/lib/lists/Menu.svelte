<script lang="ts" module>
  import type { IconName } from "./Icon.svelte";

  export interface MenuRow {
    name: string;
    run: () => void;
    icon?: IconName;
    checked?: boolean;
    /** One more thing about it, at the end of the row. */
    line?: string;
    /** Starts a new group, with this heading if it is text. */
    newGroup?: boolean | string;
    /** It deletes. */
    danger?: boolean;
    /** The menu stays open after the press. */
    stays?: boolean;
    /** A row that shows or hides something. */
    shows?: boolean;
    colour?: string;
  }
</script>

<script lang="ts">
  import type { Placement, VirtualElement } from "@floating-ui/dom";
  import { untrack } from "svelte";
  import { moveMenuFocus } from "../menuKeys";
  import Icon from "./Icon.svelte";
  import Popover from "./Popover.svelte";

  let { at, placement, label, rows, note = "", isQuestion = false, width = 210, finds, words = $bindable(""), names, cursor, onclose }: {
    at: Element | VirtualElement;
    placement?: Placement;
    label: string;
    rows: readonly MenuRow[];
    /** A sentence over the rows. */
    note?: string;
    /** It opens by itself. So it takes the focus only from the value, and a quick Enter answers nothing. */
    isQuestion?: boolean;
    width?: number;
    /** With this placeholder, a field for `words` stands over the rows. */
    finds?: string;
    words?: string;
    /** A field over the rows with the name of what the menu is about. Enter, or a close without Escape, takes it. */
    names?: { label: string; name: string; placeholder?: string; take: (name: string) => void };
    /** The row that Enter takes, while the keyboard stays in a field outside the menu. */
    cursor?: number;
    onclose: (back: boolean) => void;
  } = $props();

  let named = $state(untrack(() => names?.name ?? ""));
  function close(back: boolean): void {
    const name = named.trim();
    onclose(back);
    if (names && name && name !== names.name) names.take(name);
  }
  const items = (panel: HTMLElement) => [...panel.querySelectorAll<HTMLElement>("[role=menuitem]")];

  function focus(panel: HTMLElement): void {
    if (cursor !== undefined) return;
    if (isQuestion) { if (document.activeElement === document.body || (at instanceof Element && at.contains(document.activeElement))) panel.focus({ preventScroll: true }); }
    else {
      const input = panel.querySelector("input");
      (input ?? items(panel)[0] ?? panel).focus({ preventScroll: true });
      if (names) input?.select();
    }
  }
  function press(row: MenuRow): void { if (!row.stays) close(true); row.run(); }
  function key(event: KeyboardEvent, panel: HTMLElement): void {
    if (event.key === "Tab") { event.preventDefault(); close(true); return; }
    if (!(event.target instanceof HTMLInputElement)) { moveMenuFocus(event, items(panel)); return; }
    if (event.key === "Enter" && !event.isComposing) {
      event.preventDefault();
      if (names || !words.trim()) close(true);
      else if (rows[0]) press(rows[0]);
    } else if (event.key.startsWith("Arrow") && !/Left|Right/.test(event.key)) moveMenuFocus(event, items(panel));
  }
</script>

<Popover {at} {placement} role="menu" {label} {width} onclose={close} onkey={key} onopen={focus}>
  {#if names}<input type="text" placeholder={names.placeholder} aria-label={names.label} autocomplete="off" spellcheck="false" bind:value={named} onkeydown={event => { if (event.key === "Escape") named = names.name; }}>{/if}
  {#if finds !== undefined}<input type="text" placeholder={finds} aria-label={finds} autocomplete="off" spellcheck="false" bind:value={words}>{/if}
  {#if note}<p>{note}</p>{/if}
  {#each rows as row, index (index)}
    {#if row.newGroup && (index || names || finds !== undefined)}<hr>{/if}
    {#if typeof row.newGroup === "string"}<p>{row.newGroup}</p>{/if}
    <button type="button" role="menuitem" class:is-danger={row.danger} class:off={row.shows === false} style:background={cursor === index ? "var(--state-step)" : undefined} onpointerdown={event => { if (cursor !== undefined) event.preventDefault(); }} onclick={() => press(row)}>
      {#if row.icon}<Icon name={row.icon} />{:else if row.colour}<i style:background={`var(--chart-series-${row.colour})`}></i>{/if}<span>{row.name}</span>{#if row.line}<small>{row.line}</small>{/if}{#if row.shows !== undefined}<Icon name={row.shows ? "shown" : "hidden"} says={row.shows ? "Shows" : "Hidden"} />{:else if row.checked}<Icon name="check" says="On" />{/if}
    </button>
  {/each}
</Popover>

<style>
  input { display:block; box-sizing:border-box; width:calc(100% - 4px); height:32px; margin:2px 2px 4px; padding:0 10px; border:0; border-radius:9px; outline:0; background:var(--popover-well); color:var(--tone-strong); font:400 var(--type-row)/20px var(--font-ui); }
  input::placeholder { color:var(--tone-faint-words); }
  p { margin:0; padding:6px 10px; color:var(--tone-secondary); font:450 var(--type-small)/18px var(--font-ui); overflow-wrap:anywhere; }
  button { display:flex; align-items:center; gap:9px; width:100%; min-height:32px; padding:6px 10px; border:0; border-radius:var(--radius-md); background:none; color:var(--tone-primary); font:450 var(--type-small)/20px var(--font-ui); text-align:start; cursor:pointer; }
  button:focus-visible { outline:0; }
  button :global(svg) { color:var(--tone-tertiary); }
  span { flex:1 1 auto; min-width:0; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
  small { flex:0 20 auto; min-width:48px; max-width:55%; overflow:hidden; color:var(--tone-tertiary); font-size:inherit; text-align:end; text-overflow:ellipsis; white-space:nowrap; }
  i { flex:none; width:8px; height:8px; margin:0 4px; border-radius:50%; }
  .off { color:var(--tone-tertiary); }
  .is-danger, .is-danger :global(svg) { color:var(--cv-danger); }
  hr { margin:var(--space-1) 10px; border:0; border-top:var(--border-hairline) solid var(--border-color); }
  @media (pointer: coarse) { button { min-height:44px; } }
</style>

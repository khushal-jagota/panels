<script lang="ts" module>
  import type { IconName } from "./Icon.svelte";

  export interface MenuRow {
    name: string;
    run: () => void;
    icon?: IconName;
    checked?: boolean;
    /** One more thing about it, at the end of the row. */
    line?: string;
    /** Starts a new group. */
    newGroup?: boolean;
  }
</script>

<script lang="ts">
  import type { VirtualElement } from "@floating-ui/dom";
  import { moveMenuFocus } from "../menuKeys";
  import Icon from "./Icon.svelte";
  import Popover from "./Popover.svelte";

  let { at, label, rows, note = "", isQuestion = false, width = 210, finds, words = $bindable(""), onclose }: {
    at: Element | VirtualElement;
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
    onclose: (back: boolean) => void;
  } = $props();

  const items = (panel: HTMLElement) => [...panel.querySelectorAll<HTMLElement>("[role=menuitem]")];

  function focus(panel: HTMLElement): void {
    if (isQuestion) { if (document.activeElement === document.body || (at instanceof Element && at.contains(document.activeElement))) panel.focus({ preventScroll: true }); }
    else (panel.querySelector("input") ?? items(panel)[0] ?? panel).focus({ preventScroll: true });
  }
  function press(row: MenuRow): void { onclose(true); row.run(); }
  function key(event: KeyboardEvent, panel: HTMLElement): void {
    if (event.key === "Tab") { event.preventDefault(); onclose(true); return; }
    if (!(event.target instanceof HTMLInputElement)) { moveMenuFocus(event, items(panel)); return; }
    if (event.key === "Enter" && !event.isComposing) {
      event.preventDefault();
      const first = rows[0];
      if (words.trim() && first) press(first); else onclose(true);
    } else if (event.key.startsWith("Arrow") && !/Left|Right/.test(event.key)) moveMenuFocus(event, items(panel));
  }
</script>

<Popover {at} role="menu" {label} {width} {onclose} onkey={key} onopen={focus}>
  {#if finds !== undefined}<input type="text" placeholder={finds} aria-label={finds} autocomplete="off" spellcheck="false" bind:value={words}>{/if}
  {#if note}<p>{note}</p>{/if}
  {#each rows as row, index (index)}
    {#if row.newGroup && index}<hr>{/if}
    <button type="button" role="menuitem" onclick={() => press(row)}>
      {#if row.icon}<Icon name={row.icon} />{/if}<span>{row.name}</span>{#if row.checked}<Icon name="check" />{:else if row.line}<small>{row.line}</small>{/if}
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
  small { flex:0 20 auto; min-width:48px; max-width:55%; overflow:hidden; color:var(--tone-tertiary); font-size:inherit; text-overflow:ellipsis; white-space:nowrap; }
  hr { margin:var(--space-1) 10px; border:0; border-top:var(--border-hairline) solid var(--border-color); }
  @media (pointer: coarse) { button { min-height:44px; } }
</style>

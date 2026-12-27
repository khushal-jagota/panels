<script lang="ts" module>
  import type { ToolChoice } from "../../../../server/shared/connections";
  export const TOOL_CHOICES: readonly ToolChoice[] = ["allow", "ask", "off"];
  export const CHOICE_LABEL: Record<ToolChoice, string> = { allow: "Allow", ask: "Ask first", off: "Off" };
</script>

<script lang="ts">
  import { nextChoice } from "../../lib/connections/nextChoice";

  /* Allow, Ask or Off, as three marks. `value` is null for a group whose tools differ. */
  let { label, value, preview = null, tips = CHOICE_LABEL, onpick, onpoint }: {
    label: string;
    value: ToolChoice | null;
    /** What a press on the group would set here. */
    preview?: ToolChoice | null;
    tips?: Record<ToolChoice, string>;
    onpick: (choice: ToolChoice) => void;
    onpoint?: (choice: ToolChoice | null) => void;
  } = $props();
  const at = $derived(value === null ? -1 : TOOL_CHOICES.indexOf(value));
  let root: HTMLElement;
  function keydown(event: KeyboardEvent): void {
    const next = nextChoice(event.key, Math.max(at, 0), TOOL_CHOICES.length);
    if (next === null) return;
    event.preventDefault();
    root.querySelectorAll<HTMLElement>("button")[next]?.focus();
    onpick(TOOL_CHOICES[next]!);
  }
</script>

<!-- svelte-ignore a11y_interactive_supports_focus -->
<span bind:this={root} class="choice-keys" role="radiogroup" aria-label={label} onkeydown={keydown}>
  <span class="thumb" class:none={at < 0} style:transform={`translateX(calc(${Math.max(at, 0)} * (100% + 2px)))`}></span>
  {#each TOOL_CHOICES as choice, index (choice)}
    <button type="button" role="radio" class="choice-key" class:preview={preview === choice && value !== choice} data-choice={choice}
      aria-checked={value === choice} aria-label={CHOICE_LABEL[choice]} title={tips[choice]} tabindex={index === Math.max(at, 0) ? 0 : -1}
      onclick={() => onpick(choice)} onpointerenter={() => onpoint?.(choice)} onpointerleave={() => onpoint?.(null)}
      onfocus={event => { if (event.currentTarget.matches(":focus-visible")) onpoint?.(choice); }} onblur={() => onpoint?.(null)}>
      <svg viewBox="0 0 24 24" aria-hidden="true">
        {#if choice === "allow"}<path d="m5 12.5 4.5 4.5L19 7.5" />
        {:else if choice === "ask"}<path d="M8.5 8.5a3.6 3.6 0 1 1 5.2 3.3c-1.2.6-1.7 1.3-1.7 2.7" /><path d="M12 19h.01" />
        {:else}<circle cx="12" cy="12" r="7.5" /><path d="M6.7 17.3 17.3 6.7" />{/if}
      </svg>
    </button>
  {/each}
</span>

<style>
  .choice-keys { --choice-width:30px; position:relative; flex:none; display:grid; grid-template-columns:repeat(3, var(--choice-width)); gap:2px; padding:2px; border-radius:var(--radius-md); background:var(--surface-recessed); }
  .thumb { position:absolute; top:2px; bottom:2px; left:2px; width:var(--choice-width); border-radius:6px; background:var(--popover-choice-fill); box-shadow:var(--popover-choice-shadow); transition:transform var(--motion-slow) var(--motion-ease), opacity var(--motion-base) var(--motion-ease); }
  .thumb.none { opacity:0; }
  .choice-key { position:relative; display:grid; place-items:center; height:24px; padding:0; border:0; border-radius:6px; background:none; color:var(--tone-tertiary); cursor:pointer; transition:color var(--motion-base) var(--motion-ease), box-shadow var(--motion-base) var(--motion-ease); }
  .choice-key svg { width:15px; height:15px; fill:none; stroke:currentColor; stroke-width:1.8; stroke-linecap:round; stroke-linejoin:round; }
  .choice-key:hover { color:var(--tone-strong); }
  .choice-key[aria-checked="true"] { color:var(--tone-strong); }
  .choice-key[data-choice="ask"][aria-checked="true"] { color:var(--cv-accent); }
  .choice-key[data-choice="off"][aria-checked="true"] { color:var(--accent-error); }
  .choice-key.preview { color:var(--tone-strong); background:var(--cv-accent-wash); box-shadow:inset 0 0 0 1px var(--cv-accent); }
  .choice-key:focus-visible { outline:var(--focus-width) solid var(--focus-ring); outline-offset:0; }
  @media (max-width:720px) { .choice-keys { --choice-width:40px; } .choice-key { height:32px; } }
  @media (prefers-reduced-motion:reduce) { .thumb, .choice-key { transition:none; } }
</style>

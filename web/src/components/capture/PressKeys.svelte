<script lang="ts">
  import type { CaptureKeys } from "../../../../desktop/src/bridge";
  import { keyGlyphs } from "../../lib/capture/keys.svelte";
  import Button from "../Button.svelte";

  let { free, use, cancel }: { free: (keys: CaptureKeys) => Promise<boolean>; use: (keys: CaptureKeys) => void; cancel: () => void } = $props();
  let caps = $state<string[]>([]);
  let chosen = $state.raw<CaptureKeys>();
  let problem = $state("");
  let turn = 0;

  async function press(event: KeyboardEvent) {
    if (["Escape", "Tab", "Enter"].includes(event.key)) return;
    event.preventDefault();
    if (event.repeat) return;
    const keys = { code: event.code, alt: event.altKey, shift: event.shiftKey, control: event.ctrlKey, command: event.metaKey };
    const whole = /^(Key[A-Z]|Digit\d)$/.test(keys.code);
    caps = keyGlyphs(whole ? keys : { ...keys, code: "" });
    chosen = undefined;
    problem = "";
    const mine = ++turn;
    if (!whole) return;
    if (!keys.alt && !keys.control && !keys.command) { problem = "Add ⌃, ⌥ or ⌘."; return; }
    const isFree = await free(keys);
    if (mine !== turn) return;
    if (isFree) chosen = keys; else problem = "Another app uses these keys.";
  }
</script>

<svelte:window onkeydown={event => void press(event)} />
<h2 id="title">Press the keys that you want</h2>
<!-- svelte-ignore a11y_no_noninteractive_tabindex -->
<div class="field" tabindex="0" role="group" aria-label={caps.length ? caps.join(" ") : "Press keys"} {@attach element => element.focus()}>
  {#each caps as cap (cap)}<kbd>{cap}</kbd>{:else}Press keys{/each}
</div>
<p role="status">{problem}</p>
<div class="answers">
  <Button variant="primary" class="wide" disabled={!chosen} onclick={() => { if (chosen) use(chosen); }}>Use these keys</Button>
  <Button variant="ghost" class="wide" onclick={cancel}>Cancel</Button>
</div>

<style>
  h2 { margin:0 0 16px; font-size:17px; line-height:24px; font-weight:600; color:var(--tone-strong); }
  .field { display:flex; justify-content:center; align-items:center; gap:6px; min-height:64px; margin:0 0 var(--space-2); border-radius:10px; outline:0; background:var(--surface-recessed); box-shadow:0 0 0 2px var(--focus-ring); color:var(--tone-tertiary); font-size:var(--type-row); }
  kbd { display:grid; place-items:center; box-sizing:border-box; min-width:36px; height:36px; padding:0 8px; border-radius:var(--radius-md); background:var(--surface-input); color:var(--tone-strong); font:500 16px var(--font-ui); }
  p { min-height:20px; margin:0 0 var(--space-4); font-size:var(--type-small); color:var(--tone-secondary); }
  .answers { display:grid; gap:var(--space-1); }
  .answers :global(.wide) { width:100%; min-height:36px; }
</style>

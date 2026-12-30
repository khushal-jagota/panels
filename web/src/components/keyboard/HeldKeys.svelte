<script lang="ts">
  /** While ⌘ (Ctrl on Windows and Linux) is held alone, each control shows its own key. */
  import { onMount } from "svelte";
  import { fade } from "svelte/transition";
  import { POPOVER_EXIT_MS } from "../../lib/motion/timings";
  import { isMacPlatform, SHORTCUTS, shortcutCaps, type ShortcutId } from "../../lib/keyboard/shortcuts";
  import { shortcutAction } from "../../lib/keyboard/layer.svelte";

  const HOLD_MS = 380;
  type Mark = { id: ShortcutId; caps: string; left: number; top: number };
  let marks = $state.raw<Mark[] | null>(null);

  function read(): Mark[] {
    const found: Mark[] = [];
    const seen = new Set<string>();
    const mark = (id: ShortcutId, control: Element): void => {
      const box = control.getBoundingClientRect();
      if (seen.has(id) || !box.width || control.closest("[inert]") || getComputedStyle(control).visibility === "hidden") return;
      seen.add(id);
      const above = box.top > 60;
      found.push({ id, caps: shortcutCaps(id).join(""), left: Math.max(26, Math.min(innerWidth - 26, box.left + box.width / 2)), top: above ? box.top - 6 : box.bottom + 24 });
    };
    const from = document.activeElement === document.body ? null : document.activeElement;
    for (const id of ["approve", "sendBack"] as const) {
      const control = shortcutAction(id, from)?.target?.(from);
      if (control) mark(id, control);
      else seen.add(id);
    }
    for (const control of document.querySelectorAll<HTMLElement>("[data-shortcut]")) {
      const id = control.dataset.shortcut as ShortcutId;
      if (SHORTCUTS[id]?.chord && shortcutAction(id, from)) mark(id, control);
    }
    // Two signs on one line do not touch.
    found.sort((a, b) => b.left - a.left);
    found.forEach((one, at) => {
      const right = found.slice(0, at).findLast((other) => Math.abs(other.top - one.top) < 20);
      if (right) one.left = Math.min(one.left, right.left - (one.caps.length + right.caps.length) * 5 - 20);
    });
    return found;
  }
  onMount(() => {
    const held = isMacPlatform() ? "Meta" : "Control";
    let timer: ReturnType<typeof setTimeout> | undefined;
    const end = () => { clearTimeout(timer); marks = null; };
    const down = (event: KeyboardEvent) => {
      // ⇧⌘↩ needs Shift too, so Shift keeps the signs.
      if (event.key === "Shift" && marks) return;
      if (event.key !== held || event.shiftKey || event.altKey) return end();
      if (!event.repeat && !marks) { clearTimeout(timer); timer = setTimeout(() => { marks = read(); }, HOLD_MS); }
    };
    const up = (event: Event) => { if (!(event instanceof KeyboardEvent && event.key === "Shift")) end(); };
    window.addEventListener("keydown", down, true);
    window.addEventListener("keyup", up, true);
    window.addEventListener("pointerdown", up, true);
    window.addEventListener("blur", up);
    return () => {
      end();
      window.removeEventListener("keydown", down, true);
      window.removeEventListener("keyup", up, true);
      window.removeEventListener("pointerdown", up, true);
      window.removeEventListener("blur", up);
    };
  });
</script>

{#if marks}
  <div class="held-keys" aria-hidden="true" data-held-keys transition:fade={{ duration: POPOVER_EXIT_MS }}>
    {#each marks as mark (mark.id)}<kbd data-held={mark.id} style:left={`${mark.left}px`} style:top={`${mark.top}px`}>{mark.caps}</kbd>{/each}
    <p><kbd>{shortcutCaps("commands")[0]}</kbd> Find anything</p>
  </div>
{/if}

<style>
  .held-keys { position:fixed; inset:0; z-index:60; pointer-events:none; font:500 13px/1 var(--font-ui); }
  kbd { padding:5px 8px; border-radius:7px; background:var(--tone-strong); color:var(--surface-1); font:inherit; white-space:nowrap; }
  .held-keys > kbd { position:absolute; translate:-50% -100%; box-shadow:0 2px 8px rgb(0 0 0 / 18%); }
  p { position:absolute; left:50%; top:22vh; translate:-50% 0; display:flex; align-items:center; gap:10px; margin:0; padding:10px 16px 10px 10px; border-radius:12px; background:var(--surface-raised); color:var(--tone-strong);
    box-shadow:0 0 0 1px var(--border-raised), var(--shadow-dialog); font-size:15px; }
</style>

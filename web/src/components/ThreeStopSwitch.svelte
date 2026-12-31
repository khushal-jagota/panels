<script lang="ts">
  import { shortcutAttributes, type ShortcutId } from "../lib/keyboard/shortcuts";
  import { pulseTiming, reducedMotion } from "../lib/stage/seams";

  type Stop = 0 | 1 | 2;
  let { setting, names, label, shortcut, named = false, select, ...attributes }: {
    setting: Stop;
    names: readonly [string, string, string];
    label: string;
    shortcut: ShortcutId;
    named?: boolean;
    select: (stop: Stop) => void;
    [attribute: `data-${string}`]: unknown;
  } = $props();

  let aimed = $state<Stop | null>(null);
  let dragging = $state(false);
  let press: { pointerId: number; x: number } | null = null;
  const next = { 0: 1, 1: 2, 2: 0 } as const;
  const move = (stop: Stop) => { if (stop !== setting) select(stop); };
  const cycle = () => select(next[setting]);

  let pulsePhase = $state<"fresh" | "settling" | null>(null);
  let shownSetting: Stop | null = null;
  // A read during a change makes the browser lay out the page once more.
  let timing: ReturnType<typeof pulseTiming>;
  $effect(() => {
    const current = setting;
    const changed = shownSetting !== null && current !== shownSetting;
    shownSetting = current;
    timing ??= pulseTiming();
    if (!changed) return;
    if (reducedMotion()) { pulsePhase = null; return; }
    pulsePhase = "fresh";
    const toSettling = setTimeout(() => { pulsePhase = "settling"; }, timing.in + timing.hold);
    const toRest = setTimeout(() => { pulsePhase = null; }, timing.total);
    return () => { clearTimeout(toSettling); clearTimeout(toRest); };
  });

  function stopAt(event: PointerEvent): Stop {
    const { left, width } = (event.currentTarget as HTMLElement).getBoundingClientRect();
    const x = (event.clientX - left) / width * 66;
    return x < 24 ? 0 : x < 42 ? 1 : 2;
  }

  function pointerDown(event: PointerEvent): void {
    if (event.button !== 0 || press) return;
    press = { pointerId: event.pointerId, x: event.clientX };
    (event.currentTarget as HTMLElement).setPointerCapture(event.pointerId);
  }

  function pointerMove(event: PointerEvent): void {
    if (press && event.pointerId !== press.pointerId) return;
    aimed = stopAt(event);
    if (press && (dragging || Math.abs(event.clientX - press.x) > 4)) {
      dragging = true;
      move(aimed);
    }
  }

  function pointerUp(event: PointerEvent): void {
    if (event.pointerId !== press?.pointerId) return;
    const stop = stopAt(event);
    // Read this before the change, because the changed page needs a new layout.
    const bounds = (event.currentTarget as HTMLElement).getBoundingClientRect();
    if (!dragging && stop === setting) cycle();
    else move(stop);
    aimed = event.clientX >= bounds.left && event.clientX <= bounds.right
      && event.clientY >= bounds.top && event.clientY <= bounds.bottom ? stop : null;
    press = null;
    dragging = false;
  }

  function cancelPointer(event: PointerEvent): void {
    if (event.pointerId !== press?.pointerId) return;
    press = null;
    dragging = false;
    aimed = null;
  }

  function keyDown(event: KeyboardEvent): void {
    switch (event.key) {
      case "ArrowRight":
      case "ArrowUp":
        move(setting === 0 ? 1 : 2);
        break;
      case "ArrowLeft":
      case "ArrowDown":
        move(setting === 2 ? 1 : 0);
        break;
      case "Home":
        move(0);
        break;
      case "End":
        move(2);
        break;
      case "Enter":
      case " ":
        if (!event.repeat) cycle();
        break;
      default:
        return;
    }
    event.preventDefault();
    aimed = null;
  }
</script>

<button
  type="button"
  class="focus-switch"
  role="slider"
  aria-label={label}
  aria-valuemin={0}
  aria-valuemax={2}
  aria-valuenow={setting}
  aria-valuetext={names[setting]}
  {...shortcutAttributes(shortcut, named ? names[setting] : undefined)}
  {...attributes}
  data-setting={setting}
  data-dragging={dragging ? "" : undefined}
  data-fresh={pulsePhase === "fresh" ? "" : undefined}
  data-settling={pulsePhase === "settling" ? "" : undefined}
  onpointerdown={pointerDown}
  onpointerenter={pointerMove}
  onpointermove={pointerMove}
  onpointerup={pointerUp}
  onpointercancel={cancelPointer}
  onlostpointercapture={cancelPointer}
  onpointerleave={() => { if (!press) aimed = null; }}
  onkeydown={keyDown}
  onclick={(event) => {
    if (event.detail === 0) {
      aimed = null;
      cycle();
    }
  }}
>
  <span class="focus-switch-track" aria-hidden="true">
    {#each names as name, stop (name)}
      <span class="focus-switch-stop" data-aimed={aimed === stop && stop !== setting && !dragging ? "" : undefined}></span>
    {/each}
    <span class="focus-switch-knob"></span>
  </span>
</button>

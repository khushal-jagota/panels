<script lang="ts">
  import { onDestroy } from "svelte";
  import LinkObject from "./LinkObject.svelte";

  let { href }: { href: string } = $props();
  let sound = $state.raw<HTMLAudioElement | null>(null);
  let progress = $state(0);
  const RING_STEPS = 250;

  function stop(): void {
    sound?.pause();
    sound = null;
    progress = 0;
  }
  function press(): void {
    if (sound) return stop();
    const playing = new Audio(href);
    sound = playing;
    const follow = () => {
      if (sound !== playing) return;
      progress = playing.duration ? playing.currentTime / playing.duration : 0;
      // One step for each pixel of the ring's edge. More steps show nothing more.
      setTimeout(follow, Math.max(16, (playing.duration || 1) * 1000 / RING_STEPS));
    };
    playing.onended = stop;
    playing.play().then(follow, () => { if (sound === playing) stop(); });
  }
  onDestroy(stop);
</script>

<button type="button" class:on={sound !== null} style:--progress={progress} aria-label={sound ? "Stop" : "Play"} onclick={press}><LinkObject object="sound" /></button>

<style>
  button { flex: none; display: grid; place-items: center; width: 40px; height: 40px; padding: 0; border: 0; border-radius: 50%; background: none; cursor: pointer; }
  button :global(.ob-hold), .on :global(.ob-go) { display: none; }
  .on :global(.ob-hold) { display: inline; }
  button :global(.ob-face) { transition: fill var(--timing-state-duration) var(--timing-ease); }
  button:hover :global(.ob-face) { fill: var(--link-object-face-hover); }
  .on { background: conic-gradient(var(--accent-bright) calc(var(--progress) * 1turn), var(--link-object-soft) 0); }
  .on :global(.object) { scale: .92; }
</style>

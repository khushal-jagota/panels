<script lang="ts" module>
  export type VoiceBox = { id: number; x: number; y: number; height: number };
</script>

<script lang="ts">
  import { onDestroy } from "svelte";
  import { createVoiceCapture, type VoiceCaptureState } from "../../lib/conversation/voiceCapture";

  let { boxes, port, frame, scale, above }: {
    boxes: VoiceBox[]; port: MessagePort; frame: HTMLIFrameElement; scale: number; above: number;
  } = $props();
  let active = $state<number | null>(null);
  let voiceState = $state.raw<VoiceCaptureState>({ phase: "idle" });
  let bounds = $state("");
  $effect(() => {
    const target = frame;
    const observer = new ResizeObserver(() => {
      const css = getComputedStyle(target);
      bounds = `left:${target.offsetLeft + parseFloat(css.paddingLeft)}px;top:${target.offsetTop + parseFloat(css.paddingTop)}px;width:${target.clientWidth - parseFloat(css.paddingLeft) - parseFloat(css.paddingRight)}px;height:${target.clientHeight - parseFloat(css.paddingTop)}px`;
    });
    observer.observe(target);
    return () => observer.disconnect();
  });
  const capture = createVoiceCapture({
    onState: (next) => { voiceState = next; },
    onTranscript: (words) => {
      port.postMessage({ field: active, words });
      active = null;
    }
  });
  function cancel() {
    capture.cancel();
    active = null;
  }
  onDestroy(cancel);
  $effect(() => {
    if (active !== null && !boxes.some(box => box.id === active)) cancel();
  });
  function press(id: number) {
    if (active === null || (voiceState.phase === "idle" && voiceState.startError)) {
      active = id;
      void capture.startRecording();
    } else if (voiceState.phase === "recording") capture.stopRecording();
    else if (voiceState.phase === "failed") capture.retry();
  }
</script>

<div class="microphones" style={bounds} style:transform={`scale(${scale})`}>
  {#each boxes as box (box.id)}
    {@const here = active === box.id}
    <div class="controls" style:left={`${box.x}px`} style:top={`${above + box.y}px`} style:height={`${box.height}px`}>
      {#if here}
        {#if voiceState.phase === "idle" && voiceState.startError}<span role="alert">Microphone unavailable</span>{/if}
        <button type="button" aria-label="Cancel dictation" onclick={cancel}>×</button>
      {/if}
      <button type="button" disabled={active !== null && (!here || voiceState.phase === "transcribing" || (voiceState.phase === "idle" && !voiceState.startError))}
        aria-label={!here ? "Dictate" : voiceState.phase === "recording" ? "Stop and transcribe" : voiceState.phase === "transcribing" ? "Transcribing" : "Retry dictation"}
        onclick={() => press(box.id)}>
        {#if !here}
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <rect x="9" y="3.5" width="6" height="11" rx="3" />
            <path d="M5.5 11.5a6.5 6.5 0 0 0 13 0M12 18v2.5" />
          </svg>
        {:else if voiceState.phase === "recording"}<span class="stop"></span>
        {:else if voiceState.phase === "failed" || (voiceState.phase === "idle" && voiceState.startError)}↻
        {:else}…{/if}
      </button>
    </div>
  {/each}
</div>

<style>
  .microphones { position:absolute; pointer-events:none; overflow:hidden; transform-origin:0 0; }
  .controls { position:absolute; transform:translate(calc(22px - 100%), -50%); display:flex; align-items:center; }
  button { all:unset; display:grid; place-items:center; height:100%; width:44px; cursor:pointer; pointer-events:auto; font-size:22px; color:var(--strong); }
  button:disabled { opacity:.5; cursor:default; }
  button:focus-visible { outline:2px solid currentColor; outline-offset:-4px; }
  .controls:has(button + button) { background:var(--surface, Canvas); border-radius:12px; }
  svg { width:22px; height:22px; stroke:currentColor; stroke-width:1.9; stroke-linecap:round; fill:none; }
  .stop { width:14px; height:14px; border-radius:3px; background:#df3447; }
  [role=alert] { font-size:13px; white-space:nowrap; padding-left:6px; }
</style>

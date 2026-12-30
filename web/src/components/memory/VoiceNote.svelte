<script module lang="ts">
  const draft = $state({ text: "", id: crypto.randomUUID(), busy: false, preview: "", message: "" });
</script>

<script lang="ts">
  import { voiceNoteInBox } from "../../lib/conversation/voiceNotes.svelte";
  import { formatVoiceTime, voiceFailureText } from "../../lib/conversation/voiceCapture";
  import { mutateJson } from "../../lib/mutate";
  import { errorMessage } from "../../lib/ui";
  import SettingsSection from "../settings/SettingsSection.svelte";
  import Button from "../Button.svelte";

  const voice = voiceNoteInBox(() => "memory:voice", draft);
  let file = $state<HTMLInputElement>();
  function changed() {
    draft.preview = "";
    draft.message = "";
    draft.id = crypto.randomUUID();
  }
  async function send() {
    draft.busy = true;
    draft.message = "";
    try {
      const result = await mutateJson<{ preview?: string; problem?: string; slug?: string; receipt?: string }>("/api/memory/voice", {
        method: "POST", limitMs: 1_830_000,
        body: { id: draft.id, transcript: draft.text, approval: draft.preview || undefined }
      });
      draft.preview = result.preview ?? "";
      if (result.slug) {
        draft.text = "";
        changed();
        draft.message = `Saved in ${result.slug}.\n${result.receipt ?? ""}`;
      } else draft.message = result.problem ?? "";
    } catch (error) {
      draft.message = errorMessage(error);
    } finally { draft.busy = false; }
  }
</script>

<SettingsSection title="Voice note" note="Check the words before you send them. Your staff can read the saved text. Memory does not keep the audio.">
  <div class="note">
    {#if voice.state.phase === "idle"}
      <textarea aria-label="Voice note transcript" rows="4" placeholder="Record a note, choose audio or paste a transcript"
        bind:value={draft.text} disabled={draft.busy} oninput={changed}></textarea>
      {#if draft.preview}<p>{draft.preview}</p>{/if}
      <div class="actions">
        {#if !draft.text.trim()}
          {#if voice.available}<Button onclick={() => { changed(); voice.start(); }}>Record</Button>{/if}
          <input hidden type="file" accept="audio/webm,audio/mp4,audio/ogg,audio/wav,.m4a" bind:this={file} onchange={(event) => {
            const audio = event.currentTarget.files?.[0];
            if (audio) { changed(); voice.transcribeFile(audio); }
            event.currentTarget.value = "";
          }} />
          <Button onclick={() => file?.click()}>Choose audio</Button>
        {:else}
          <Button disabled={draft.busy} onclick={() => { draft.text = ""; changed(); }}>Discard</Button>
          <Button variant="primary" disabled={draft.busy} onclick={send}>{draft.busy ? "Filing…" : draft.preview ? "Approve and save" : "Send to memory"}</Button>
        {/if}
      </div>
      {#if voice.state.startError}<p>Allow microphone access or choose an audio file.</p>{/if}
    {:else}
      <div class="actions">
        {#if voice.state.phase === "recording"}
          <Button variant="primary" onclick={voice.stop}>Stop {formatVoiceTime(voice.state.elapsedMs)}</Button>
        {:else if voice.state.phase === "failed"}
          <p>{voiceFailureText(voice.state)}</p><Button onclick={voice.retry}>Retry</Button>
        {:else}Transcribing…{/if}
        <Button onclick={voice.cancel}>Cancel</Button>
      </div>
    {/if}
    <p role="status">{draft.message}</p>
  </div>
</SettingsSection>

<style>
  .note { padding: var(--page-card-pad); display: grid; gap: var(--space-3); }
  textarea { box-sizing: border-box; width: 100%; padding: var(--space-3); font: inherit; color: inherit; background: var(--surface-1); border: 1px solid var(--tone-tertiary); border-radius: var(--radius-md); resize: vertical; }
  .actions { display: flex; align-items: center; gap: var(--space-2); flex-wrap: wrap; }
  p { margin: 0; white-space: pre-wrap; overflow-wrap: anywhere; }
  p:empty { display: none; }
</style>

<script lang="ts">
  /** Edit a finished result with parts, as the text that its agent filed. The server checks it in
   *  the same way. A refusal names each part that needs a change. */
  import type { InlineEditDraft } from "../../lib/inlineEditDraft";
  import Button from "../Button.svelte";
  import ErrorLine from "../ErrorLine.svelte";

  let { draft, save }: { draft: InlineEditDraft; save: (raw: string, replaced: string) => Promise<unknown> } = $props();

  function close(): void {
    draft.value = null;
    draft.error = null;
    draft.replaced = null;
  }
  async function send(): Promise<void> {
    const text = draft.value ?? "";
    if (draft.saving) return;
    if (text === draft.replaced) return close();
    draft.saving = true;
    draft.error = null;
    try {
      await save(text, draft.replaced ?? "");
      close();
    } catch (error) {
      draft.error = error;
    } finally {
      draft.saving = false;
    }
  }
  function onKeydown(event: KeyboardEvent): void {
    if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) { event.preventDefault(); void send(); }
    if (event.key === "Escape" && draft.value === draft.replaced) { event.preventDefault(); event.stopPropagation(); close(); }
  }
</script>

<div class="parts-edit">
  <!-- svelte-ignore a11y_autofocus -->
  <textarea bind:value={() => draft.value ?? "", (text) => { draft.value = text; }} aria-label="Edit the parts" spellcheck="true"
    autofocus readonly={draft.saving} onkeydown={onKeydown} data-parts-text></textarea>
  {#if draft.error}<div class="refusal"><ErrorLine error={draft.error} /></div>{/if}
  <div class="actions">
    <Button variant="ghost" disabled={draft.saving} onclick={close}>Cancel</Button>
    <Button variant="secondary" disabled={draft.saving} onclick={() => void send()}>Save</Button>
  </div>
</div>

<style>
  textarea { display:block; box-sizing:border-box; width:100%; min-height:220px; max-height:70vh; padding:var(--space-3); border:0; border-radius:var(--radius-md); background:var(--surface-input); color:var(--tone-primary); font:var(--type-small)/1.6 var(--font-mono); resize:vertical; field-sizing:content; }
  /* On an iPhone, a smaller text would make the browser zoom in. */
  @media (pointer:coarse) { textarea { font-size:16px; } }
  .refusal { margin-top:var(--space-2); }
  /* The refusal has one line for each part. */
  .refusal :global(.error-message) { white-space:pre-wrap; }
  .refusal :global(.error-line::before) { align-self:flex-start; margin-top:calc((1lh - 6px) / 2); }
  .actions { display:flex; justify-content:flex-end; gap:var(--space-2); margin-top:var(--space-3); }
</style>

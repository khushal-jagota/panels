<script lang="ts">
  /** The words of one part, which a person changes where they stand. */
  import { isTextPicture } from "../../lib/conversation/messageParts";
  import { withEveryPicture, wordsBetweenPictures } from "../../lib/pictureText";
  import type { PartPath } from "../../lib/proposalCard/partEdit";
  import ErrorLine from "../ErrorLine.svelte";
  import InlineEdit from "../InlineEdit.svelte";
  import TextWithPictures from "../TextWithPictures.svelte";
  import type { PartEditor } from "./context";

  let { edit, path, value, label, options, markdown = false, multiline = false, copy = "" }: {
    edit: PartEditor;
    path: PartPath;
    value: string;
    label: string;
    /** The answers of a choice. */
    options?: readonly string[];
    markdown?: boolean;
    multiline?: boolean;
    /** Names a second place that shows the same words, so that each keeps its own draft. */
    copy?: string;
  } = $props();
  const draft = $derived(edit.draft([...path, copy].join(".")));

  /** Pictures stand in their row. Those before and after the words never come into the editor. */
  const text = $derived(wordsBetweenPictures(value, isTextPicture));
  function saveWords(raw: string, replaced: string): Promise<unknown> {
    const { before, after } = text;
    return edit.save(path, before + withEveryPicture(raw, replaced, isTextPicture) + after, before + replaced + after);
  }

  async function choose(select: HTMLSelectElement): Promise<void> {
    draft.saving = true;
    draft.error = null;
    try {
      await edit.save(path, select.value, value);
    } catch (error) {
      draft.error = error;
      select.value = value;
    } finally {
      draft.saving = false;
    }
  }
</script>

<div class="part-edit">
  {#if options}
    <select aria-label={label} {value} disabled={draft.saving} onchange={(event) => void choose(event.currentTarget)}>
      {#each options as option (option)}<option>{option}</option>{/each}
    </select>
    {#if draft.error}<ErrorLine error={draft.error} />{/if}
  {:else if multiline}
    <TextWithPictures text={value}>
      {#snippet words()}<InlineEdit value={text.words} {draft} {markdown} multiline ariaLabel={label} placeholder="–" standsApart={isTextPicture} onSave={saveWords} />{/snippet}
    </TextWithPictures>
  {:else}
    <InlineEdit {value} {draft} {markdown} ariaLabel={label} placeholder="–" standsApart={() => false} onSave={(raw, replaced) => edit.save(path, raw, replaced)} />
  {/if}
</div>

<style>
  .part-edit { min-width:0; }
  /* The page trims free text at its edges. Here that would move a cell off the line of its label. */
  :global(.sp-box .sp-card) .part-edit :global(.markdown > p:nth-child(n)) { text-box:normal; }
  /* The unit stands beside its number, and a refusal goes below both. */
  :global(.sp-figure):has(> .part-edit) { display:flex; flex-wrap:wrap; align-items:baseline; }
  :global(.sp-figure) > .part-edit { display:contents; }
  :global(.sp-figure) > .part-edit > :global(.error-line) { order:1; flex:1 0 100%; box-sizing:border-box; }
  select { max-width:100%; margin:0; padding:0; border:0; background:none; color:inherit; font:inherit; letter-spacing:inherit; appearance:none; field-sizing:content; cursor:pointer; }
  /* The refusal has one line for each problem. */
  .part-edit :global(.error-line) { margin-top:var(--space-2); font-weight:var(--cv-weight-body); letter-spacing:0; line-height:1.45; text-align:left; }
  .part-edit :global(.error-message) { white-space:pre-wrap; }
  .part-edit :global(.error-line::before) { align-self:flex-start; margin-top:calc((1lh - 6px) / 2); }
</style>

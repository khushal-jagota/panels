<script lang="ts">
  import { onDestroy, untrack } from "svelte";
  import type { FileSet } from "../../../../server/starting_files/contracts";
  import { createQuery } from "../../lib/createQuery";
  import { queries } from "../../lib/queryCatalogue";
  import { saveFailureText } from "../../lib/settings/saveFailure";
  import {
    closeStartingFileEdit, closeUnchangedEdits, deleteStartingFile, editStartingFile, hasChangedFields, saveStartingFile, startingFileEdit,
    type StartingFileEdit, type StartingFileFields
  } from "../../lib/settings/startingFileEdits.svelte";
  import Button from "../Button.svelte";
  import SettingsRead from "./SettingsRead.svelte";
  import SettingsRow from "./SettingsRow.svelte";
  import SettingsSection from "./SettingsSection.svelte";
  import SettingsSheet from "./SettingsSheet.svelte";

  /* The files that each new agent of one kind finds in its home. A file opens in its row. */
  let { fileSet, first = false, empty }: { fileSet: FileSet; first?: boolean; empty: string } = $props();

  const stored = createQuery(() => queries.startingFiles());
  const files = $derived((stored.data?.starting_files ?? []).filter((file) => file.file_set === fileSet));
  const added = $derived(startingFileEdit(fileSet, null));
  onDestroy(() => closeUnchangedEdits(untrack(() => fileSet)));

  /** Only a press on Edit or Add file takes the focus, not text that was kept from before. */
  let pressed: string | null | undefined;
  function edit(file: StartingFileFields | null): void {
    pressed = file?.path ?? null;
    editStartingFile(fileSet, file);
  }
  function focus(node: HTMLElement, path: string | null): void {
    if (pressed === path) node.focus();
    pressed = undefined;
  }
  function keys(event: KeyboardEvent, path: string | null, open: StartingFileEdit): void {
    if ((event.metaKey || event.ctrlKey) && event.key === "Enter") {
      event.preventDefault();
      if (open.next.path.trim()) void saveStartingFile(fileSet, path);
    } else if (event.key === "Escape" && !hasChangedFields(open)) {
      event.preventDefault();
      closeStartingFileEdit(fileSet, path);
    }
  }

  let sheet: SettingsSheet;
  let deleting = $state({ path: "", busy: false, error: null as unknown });
  function askDelete(path: string): void {
    deleting = { path, busy: false, error: null };
    sheet.open();
  }
  async function confirmDelete(): Promise<void> {
    if (deleting.busy) return;
    deleting.busy = true;
    deleting.error = null;
    try {
      await deleteStartingFile(fileSet, deleting.path);
      await sheet.close();
    } catch (error) {
      deleting.error = error;
    } finally {
      deleting.busy = false;
    }
  }
  function cancelDelete(): void { if (!deleting.busy) void sheet.close(); }
</script>

{#snippet form(open: StartingFileEdit, path: string | null)}
  <!-- svelte-ignore a11y_no_static_element_interactions -->
  <div class="settings-form" onkeydown={(event) => keys(event, path, open)}>
    <label class="settings-field">Name
      <input class="settings-input" placeholder="guide/writing.md" autocomplete="off" autocapitalize="off" spellcheck="false" disabled={open.saving} bind:value={open.next.path} use:focus={path} />
    </label>
    <label class="settings-field">When to read it
      <input class="settings-input" placeholder="At the start" autocomplete="off" disabled={open.saving} bind:value={open.next.read_when} />
    </label>
    <label class="settings-field">Text
      <textarea class="settings-input settings-input--code" disabled={open.saving} bind:value={open.next.text}></textarea>
    </label>
    <div class="settings-actions">
      <Button variant="primary" disabled={open.saving || !open.next.path.trim()} onclick={() => void saveStartingFile(fileSet, path)}>{open.saving ? "Saving…" : "Save"}</Button>
      <Button variant="ghost" disabled={open.saving} onclick={() => closeStartingFileEdit(fileSet, path)}>Cancel</Button>
      {#if path !== null}<Button variant="ghost" class="starting-file-delete" disabled={open.saving} onclick={() => askDelete(path)}>Delete</Button>{/if}
    </div>
    {#if open.error}<div class="starting-file-error" role="alert">{saveFailureText(open.error, "Could not save the file.", "form")}</div>{/if}
  </div>
{/snippet}

<SettingsRead {first} title="Starting files" error={stored.error} hasData={stored.data !== undefined} onRetry={() => stored.refetch()}
  loadingText="Loading starting files…" failure="Could not read the starting files.">
  <SettingsSection title="Starting files" {first}>
    {#snippet action()}{#if !added}<Button variant="ghost" onclick={() => edit(null)}>Add file</Button>{/if}{/snippet}
    {#if added}
      <SettingsRow label="New file" rowId={`starting-file:${fileSet}:new`}>
        {#snippet after()}{@render form(added, null)}{/snippet}
      </SettingsRow>
    {/if}
    {#each files as file (file.path)}
      {@const open = startingFileEdit(fileSet, file.path)}
      {#if open}
        <SettingsRow label={file.path} rowId={`starting-file:${fileSet}:${file.path}`}>
          {#snippet after()}{@render form(open, file.path)}{/snippet}
        </SettingsRow>
      {:else}
        <SettingsRow label={file.path} description={file.read_when || undefined} rowId={`starting-file:${fileSet}:${file.path}`}>
          {#snippet control()}<Button variant="ghost" aria-label={`Edit ${file.path}`} onclick={() => edit(file)}>Edit</Button>{/snippet}
        </SettingsRow>
      {/if}
    {:else}
      {#if !added}<p class="settings-none">{empty}</p>{/if}
    {/each}
  </SettingsSection>
</SettingsRead>

<SettingsSheet bind:this={sheet} title={`Delete ${deleting.path}?`} onCancel={cancelDelete} data-delete-starting-file>
  <p>New agents no longer get this file. Agents that have it keep it.</p>
  {#if deleting.error}<p class="starting-file-error" role="alert">{saveFailureText(deleting.error, "Could not delete the file.")}</p>{/if}
  <div class="settings-actions">
    <Button variant="ghost" disabled={deleting.busy} onclick={cancelDelete}>Cancel</Button>
    <Button class="starting-file-delete" disabled={deleting.busy} onclick={() => void confirmDelete()}>Delete</Button>
  </div>
</SettingsSheet>

<style>
  .settings-actions :global(.starting-file-delete:not(:disabled)) { color:var(--accent-error); }
  .starting-file-error, p.starting-file-error { font-size:var(--type-small); line-height:1.45; color:var(--accent-error); }
</style>

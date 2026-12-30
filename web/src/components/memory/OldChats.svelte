<script lang="ts">
  import type { ChatExports } from "../../../../server/memory/contracts";
  import { readChatExport, type ExportChat } from "../../lib/memory/chatExport";
  import { mutateJson } from "../../lib/mutate";
  import { errorMessage } from "../../lib/ui";
  import SettingsSection from "../settings/SettingsSection.svelte";
  import Button from "../Button.svelte";

  let { formats }: { formats: ChatExports } = $props();
  type Preview = { confirmation: string; planned: number; pages: number; removed: number; redactions: number; destinations: string[] };
  type Receipt = { imported: number; unchanged: number; remaining: number; pending: number };
  let file = $state<HTMLInputElement>();
  let name = $state("");
  let rows = $state.raw<ExportChat[]>([]);
  let checked = $state<number[]>([]);
  let preview = $state<Preview>();
  let busy = $state("");
  let message = $state("");

  function select(indexes: number[]) {
    checked = indexes;
    preview = undefined;
    message = "";
  }
  async function open(exportFile: File) {
    rows = [];
    select([]);
    name = exportFile.name;
    busy = "Reading export…";
    try {
      const chats = await readChatExport(exportFile);
      if (!chats.length) throw new Error("No conversations found in this export.");
      if (chats.some(chat => chat.layout !== chats[0].layout)) throw new Error("Choose one provider’s export at a time.");
      rows = chats;
    } catch (error) {
      message = error instanceof SyntaxError ? "This export is not valid JSON." : errorMessage(error);
    } finally { busy = ""; }
  }
  async function submit() {
    busy = preview ? "Importing selected chats…" : "Checking selected chats…";
    message = "";
    try {
      const result = await mutateJson<Preview | Receipt>("/api/memory/chats", {
        method: "POST", limitMs: 1_230_000,
        body: { chats: checked.map(i => rows[i].row), format: formats[rows[0].layout].format, confirmation: preview?.confirmation }
      });
      if ("confirmation" in result) preview = result;
      else {
        preview = undefined;
        if (!result.remaining) { rows = []; checked = []; }
        message = `New or updated pages: ${result.imported}. Unchanged: ${result.unchanged}.` +
          (result.remaining ? ` Chats still to verify: ${result.remaining}. Pending pages: ${result.pending}. Preview again to retry.` : "");
      }
    } catch (error) { message = errorMessage(error); }
    finally { busy = ""; }
  }
</script>

<SettingsSection title="Old chats" note="Choose a {formats.mapping.label} or {formats.chat_messages.label} export. Only the chats you select go to this home for preview. Nothing syncs automatically.">
  <div class="chats">
    <input hidden type="file" accept=".json,.zip" bind:this={file} onchange={event => {
      const selected = event.currentTarget.files?.[0];
      if (selected) void open(selected);
      event.currentTarget.value = "";
    }} />
    <div class="actions">
      <Button disabled={!!busy} onclick={() => file?.click()}>Choose export</Button>
      {#if rows.length}<span>{name} · {formats[rows[0].layout].label}</span>{/if}
    </div>
    {#if rows.length}
      <div class="actions">
        <Button variant="ghost" disabled={!!busy} onclick={() => select(checked.length === rows.length ? [] : rows.map((_, i) => i))}>{checked.length === rows.length ? "Clear selection" : "Select all"}</Button>
        <span>{checked.length} of {rows.length} selected</span>
      </div>
      <div class="list">
        {#each rows as row, i}
          <label><input type="checkbox" disabled={!!busy} checked={checked.includes(i)}
            onchange={event => select(event.currentTarget.checked ? [...checked, i] : checked.filter(n => n !== i))} />
            <span>{row.title}</span><small>{row.date}</small>
          </label>
        {/each}
      </div>
      {#if preview}
        <p>Your staff can read these search copies in this home’s shared memory (default source). Keep the original export. Tools and attachments can be abbreviated.</p>
        <p>GBrain plans {preview.pages} {preview.pages === 1 ? "page" : "pages"} for {preview.planned} {preview.planned === 1 ? "chat" : "chats"}.
          {#if preview.removed || preview.redactions}Regular Staff removed secrets from {preview.removed} {preview.removed === 1 ? "chat" : "chats"}. GBrain found {preview.redactions} more.{:else}No recognized secrets found.{/if}</p>
        <p>Configured models can process each page. Allow about one model call per page for events, plus any enabled fact extraction or search costs.</p>
        <details><summary>Where the chats will go</summary>{#each preview.destinations as slug}<p>{slug}</p>{/each}</details>
        {#if preview.planned !== checked.length}<p>GBrain could not read every selected chat. Check the export for missing messages or dates and change the selection.</p>{/if}
      {/if}
      <div class="actions">
        <Button variant="primary" disabled={!!busy || !checked.length || (preview && preview.planned !== checked.length)} onclick={submit}>{preview ? "Import selected chats" : "Preview selection"}</Button>
        <Button disabled={!!busy} onclick={() => { rows = []; select([]); }}>Cancel</Button>
      </div>
    {/if}
    <p role="status">{busy || message}</p>
  </div>
</SettingsSection>
<style>
  .chats { display: grid; gap: var(--space-3); padding: var(--page-card-pad); overflow-wrap: anywhere; }
  .actions { display: flex; flex-wrap: wrap; align-items: center; gap: var(--space-2); }
  .list { overflow: auto; max-height: 40vh; }
  label { display: grid; grid-template-columns: auto 1fr auto; align-items: center; gap: var(--space-2); min-height: 44px; cursor: pointer; }
  small, summary { color: var(--tone-secondary); }
  p { margin: 0; }
  p:empty { display: none; }
</style>

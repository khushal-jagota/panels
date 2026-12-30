<script module lang="ts">
  import type { ExportChat } from "../../lib/memory/chatExport";
  // An import goes on when the person opens another page of the app.
  const work = $state({ name: "", busy: "", message: "" });
  let rows = $state.raw<ExportChat[]>([]);
  let checked = $state.raw(new Set<number>());
  let preview = $state.raw<{ ready: number[]; pages: number; secrets: number; unreadable: number[] }>();
</script>

<script lang="ts">
  import type { ChatExports } from "../../../../server/memory/contracts";
  import { chatParts, readChatExport } from "../../lib/memory/chatExport";
  import { mutateJson } from "../../lib/mutate";
  import { errorMessage } from "../../lib/ui";
  import SettingsSection from "../settings/SettingsSection.svelte";
  import Button from "../Button.svelte";

  let { formats }: { formats: ChatExports } = $props();
  type Answer = { pages: number; unchanged: number; secrets: number; unreadable: number[] };
  let file = $state<HTMLInputElement>();
  const label = $derived(rows.length ? formats[rows[0].layout!].label : "");
  const chats = (count: number) => `${count} ${count === 1 ? "chat" : "chats"}`;
  const named = (indexes: number[]) => indexes.length ? ` Could not read: ${indexes.map(i => rows[i].title).join(", ")}.` : "";

  function select(indexes: Iterable<number>) {
    checked = new Set(indexes);
    preview = undefined;
    work.message = "";
  }
  async function open(exportFile: File) {
    rows = [];
    select([]);
    work.name = exportFile.name;
    work.busy = "Reading export…";
    try {
      const found = await readChatExport(exportFile);
      const readable = found.filter(chat => chat.layout);
      if (!readable.length) throw new Error("No conversations found in this export.");
      if (readable.some(chat => chat.layout !== readable[0].layout)) throw new Error("Choose one provider’s export at a time.");
      rows = readable;
      const others = found.filter(chat => !chat.layout).map(chat => chat.title);
      if (others.length) work.message = `Could not read: ${others.join(", ")}.`;
    } catch (error) {
      work.message = error instanceof SyntaxError ? "This export is not valid JSON." : errorMessage(error);
    } finally { work.busy = ""; }
  }
  const send = (part: number[], save: boolean) => mutateJson<Answer>("/api/memory/chats", {
    method: "POST", limitMs: 1_230_000,
    body: { chats: part.map(i => rows[i].row), format: formats[rows[0].layout!].format, save }
  });
  async function check() {
    const wanted = [...rows.keys()].filter(i => checked.has(i));
    const result = { ready: [] as number[], pages: 0, secrets: 0, unreadable: [] as number[] };
    let done = 0;
    work.message = "";
    try {
      for (const part of chatParts(rows, wanted)) {
        work.busy = `Checked ${done} of ${chats(wanted.length)}…`;
        const answer = await send(part, false);
        const bad = new Set(answer.unreadable);
        part.forEach((index, at) => (bad.has(at) ? result.unreadable : result.ready).push(index));
        result.pages += answer.pages;
        result.secrets += answer.secrets;
        done += part.length;
      }
      preview = result;
    } catch (error) { work.message = errorMessage(error); }
    finally { work.busy = ""; }
  }
  async function save() {
    const { ready, unreadable } = preview!;
    const failed = [...unreadable];
    let done = 0, unchanged = 0;
    work.message = "";
    try {
      for (const part of chatParts(rows, ready)) {
        work.busy = `Imported ${done} of ${chats(ready.length)}. Keep this window open.`;
        const answer = await send(part, true);
        failed.push(...answer.unreadable.map(at => part[at]));
        unchanged += answer.unchanged;
        done += part.length;
      }
      const saved = ready.length + unreadable.length - failed.length;
      const added = saved - unchanged;
      const message = [
        added || !unchanged ? `Saved ${chats(added)}.` : "",
        unchanged ? `${chats(unchanged)} ${unchanged === 1 ? "was" : "were"} there already.` : "",
        named(failed)
      ].map(part => part.trim()).filter(Boolean).join(" ");
      rows = [];
      select([]);
      work.message = message;
    } catch (error) {
      preview = { ...preview!, ready: ready.slice(done), unreadable: failed };
      work.message = `${errorMessage(error)} ${done} of ${chats(ready.length)} are saved. Import again to go on with the rest.`;
    } finally { work.busy = ""; }
  }
</script>

<SettingsSection title="Old chats" note="Choose a {formats.mapping.label} or {formats.chat_messages.label} export. Only the chats you select go to your staff. Nothing syncs automatically.">
  <div class="chats">
    <input hidden type="file" accept=".json,.zip" bind:this={file} onchange={event => {
      const selected = event.currentTarget.files?.[0];
      if (selected) void open(selected);
      event.currentTarget.value = "";
    }} />
    <div class="actions">
      <Button disabled={!!work.busy} onclick={() => file?.click()}>Choose export</Button>
      {#if rows.length}<span>{work.name} · {label}</span>{/if}
    </div>
    {#if rows.length}
      <div class="actions">
        <Button variant="ghost" disabled={!!work.busy} onclick={() => select(checked.size === rows.length ? [] : rows.keys())}>{checked.size === rows.length ? "Clear selection" : "Select all"}</Button>
        <span>{checked.size} of {rows.length} selected</span>
      </div>
      <div class="list">
        {#each rows as row, i}
          <label><input type="checkbox" disabled={!!work.busy} checked={checked.has(i)}
            onchange={event => { const next = new Set(checked); if (event.currentTarget.checked) next.add(i); else next.delete(i); select(next); }} />
            <span>{row.title}</span><small>{row.date}</small>
          </label>
        {/each}
      </div>
      {#if preview}
        <p>Your staff can read these chats. Keep your export, because long tool results and attachments can be shortened.</p>
        <p>{chats(preview.ready.length)}, {preview.pages} {preview.pages === 1 ? "page" : "pages"}.
          {preview.secrets ? `Keys or passwords removed from ${chats(preview.secrets)}.` : "No keys or passwords found."}{named(preview.unreadable)}</p>
        <p>A model reads each page.</p>
      {/if}
      <div class="actions">
        <Button variant="primary" disabled={!!work.busy || !checked.size || (preview && !preview.ready.length)} onclick={() => preview ? save() : check()}>{preview ? "Import selected chats" : "Preview selection"}</Button>
        <Button disabled={!!work.busy} onclick={() => { rows = []; select([]); }}>Cancel</Button>
      </div>
    {/if}
    <p role="status">{work.busy || work.message}</p>
  </div>
</SettingsSection>
<style>
  .chats { display: grid; gap: var(--space-3); padding: var(--page-card-pad); overflow-wrap: anywhere; }
  .actions { display: flex; flex-wrap: wrap; align-items: center; gap: var(--space-2); }
  .list { overflow: auto; max-height: 40vh; }
  label { display: grid; grid-template-columns: auto 1fr auto; align-items: center; gap: var(--space-2); min-height: 44px; cursor: pointer; }
  small { color: var(--tone-secondary); }
  p { margin: 0; }
  p:empty { display: none; }
</style>

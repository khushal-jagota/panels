<script lang="ts">
  import type { ImportChoice, SavedSkill, SavedSkillSummary, SkillPreview } from "../../../../server/skills/personal_contracts";
  import { fetchJson } from "../../lib/api";
  import { onDestroy } from "svelte";
  import { mutateJson } from "../../lib/mutate";
  import { errorMessage } from "../../lib/ui";
  import Button from "../Button.svelte";
  import ExpandingRow from "../connections/ExpandingRow.svelte";
  import SkillText from "./SkillText.svelte";

  let { saved, onadded }: { saved: SavedSkillSummary[]; onadded: (items: SavedSkill[]) => void } = $props();
  let row: ExpandingRow;
  let input = $state<HTMLInputElement>();
  let over = $state(false);
  let link = $state("");
  let source = $state<"write" | "file" | "github">("file");
  let choices = $state.raw<ImportChoice[]>([]);
  let picked = $state<number[]>([]);
  let draft = $state({ name: "", description: "", instructions: "" });
  let busy = $state(false);
  let problem = $state("");
  const name = $derived(draft.name.toLowerCase().replace(/[^a-z0-9_-]+/g, "-").replace(/^[-_]+|-+$/g, ""));
  const selected = $derived(choices.filter((item, index): item is SkillPreview => "name" in item && picked.includes(index)));
  const names = $derived(source === "write" ? [name] : selected.map(item => item.name));
  const replacing = $derived(saved.filter(item => names.includes(item.name)));
  const duplicate = $derived(new Set(names).size !== names.length);
  const ready = $derived(source === "write" ? name && draft.description.trim() && draft.instructions.trim() : selected.length && !duplicate);

  let review = "";
  let closed = false;
  let timer: ReturnType<typeof setInterval> | undefined;
  function discard() {
    clearInterval(timer);
    if (review) {
      void fetchJson("/api/personal-skills/import/" + review, { method: "DELETE", keepalive: true }).catch(() => {});
      review = "";
    }
  }
  onDestroy(() => { closed = true; discard(); });

  function back() {
    discard();
    problem = "";
    choices = [];
    picked = [];
    source = "file";
  }

  async function open(file?: File) {
    if (busy) return;
    problem = "";
    busy = true;
    source = file ? "file" : "github";
    try {
      if (file && !/\.(md|zip|skill)$/i.test(file.name)) {
        problem = "Choose a SKILL.md file, a .zip or a .skill.";
        return;
      }
      if (file?.size === 0) { problem = "This file is empty."; return; }
      const path = "/api/personal-skills/import";
      const result = await fetchJson<{id: string; choices: ImportChoice[]}>(
        file ? path + "?filename=" + encodeURIComponent(file.name) : path,
        file ? { method: "POST", transport: "http", body: file, headers: { "Content-Type": "application/zip" } }
          : { method: "POST", body: { link: link.trim() } }
      );
      review = result.id;
      if (closed) { discard(); return; }
      timer = setInterval(() => {
        void fetchJson(path + "/" + review, { method: "PUT" }).catch(() => {});
      }, 5 * 60 * 1000);
      choices = result.choices;
      picked = choices.length === 1 ? [0] : [];
    } catch (cause) { problem = errorMessage(cause); }
    finally { busy = false; }
  }

  async function add() {
    if (busy || !ready) return;
    problem = "";
    busy = true;
    const revision = (key: string) => replacing.find(item => item.name === key)?.revision;
    const body = source === "write"
      ? { source, ...draft, name, replace_revision: revision(name) }
      : { source, review, skills: selected.map(item => ({ index: choices.indexOf(item), revision: item.revision, replace_revision: revision(item.name) })) };
    try {
      const items = await mutateJson<SavedSkill[]>("/api/personal-skills/add", { method: "POST", body });
      review = "";
      onadded(items);
      row.collapse();
      link = "";
      draft = { name: "", description: "", instructions: "" };
      back();
    } catch (cause) { problem = errorMessage(cause); }
    finally { busy = false; }
  }
</script>

<ExpandingRow bind:this={row} rowId="add-skill" name="Add a skill">
  {#snippet icon()}
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" aria-hidden="true"><path d="M12 5.5v13M5.5 12h13" /></svg>
  {/snippet}
  {#if source !== "write" && !choices.length}
    <form autocomplete="off" onsubmit={event => { event.preventDefault(); if (link.trim()) void open(); }}>
      <button type="button" class="drop" class:over disabled={busy} onclick={() => input?.click()}
        ondragover={event => { event.preventDefault(); over = true; }}
        ondragleave={() => { over = false; }}
        ondrop={event => { event.preventDefault(); over = false; const file = event.dataTransfer?.files[0]; if (file) void open(file); }}>
        {#if over}Drop it{:else}Drop a skill here, or <span>choose a file</span>{/if}
      </button>
      <input type="file" accept=".md,.zip,.skill" hidden bind:this={input} onchange={event => {
        const file = event.currentTarget.files?.[0];
        event.currentTarget.value = "";
        if (file) void open(file);
      }} />
      <input class="settings-input" aria-label="GitHub link" placeholder="Or paste its GitHub link" spellcheck="false" autocapitalize="off" disabled={busy} bind:value={link} />
      {#if problem}<p role="alert">{problem}</p>{/if}
      <div class="settings-actions">
        <Button type="submit" variant="primary" disabled={busy || !link.trim()}>{busy ? "Opening…" : "Open"}</Button>
        <Button variant="ghost" disabled={busy} onclick={() => { problem = ""; source = "write"; }}>Write it here</Button>
      </div>
    </form>
  {:else}
    <form autocomplete="off" onsubmit={event => { event.preventDefault(); void add(); }}>
      {#if source === "write"}
        <input class="settings-input" aria-label="Name" placeholder="Name" spellcheck="false" disabled={busy} bind:value={draft.name} />
        {#if draft.name !== name}<p>{name ? `Saved as ${name}` : "Start the name with a letter or number."}</p>{/if}
        <input class="settings-input" aria-label="When to use it" placeholder="Use when…" disabled={busy} bind:value={draft.description} />
        <textarea class="settings-input settings-input--code" aria-label="Instructions" placeholder="What to do" disabled={busy} bind:value={draft.instructions}></textarea>
      {:else}
        {#each choices as item, index}
          {#if "error" in item}
            <div><b>{item.label}</b><p role="alert">{item.error}</p></div>
          {:else}
            {#if choices.length > 1}
              <label>
                <input type="checkbox" value={index} bind:group={picked} disabled={busy} />
                <b>{item.name}</b> {item.description}
              </label>
            {:else}<b>{item.name}</b>{/if}
            {#if picked.includes(index)}
              <SkillText text={item.text} files={item.attachments.map(file => file.path)} />
              {#if item.skipped.length}
                <div>
                  <p>Left out</p>
                  <ul>{#each item.skipped as path}<li>{path}</li>{/each}</ul>
                </div>
              {/if}
              {#if item.attachments.length}<p>Scripts are copied with the other files. Nothing runs during import.</p>{/if}
            {/if}
          {/if}
        {/each}
      {/if}
      {#each replacing as item}<p>You have {item.name} already. This one replaces it.</p>{/each}
      {#if duplicate}<p role="alert">Choose one version of each skill.</p>{/if}
      {#if problem}<p role="alert">{problem}</p>{/if}
      <div class="settings-actions">
        <Button type="submit" variant="primary" disabled={busy || !ready}>
          {busy ? "Saving…" : replacing.length ? "Replace yours" : choices.length > 1 ? selected.length ? `Add ${selected.length}` : "Add" : "Add skill"}
        </Button>
        <Button variant="ghost" disabled={busy} onclick={back}>Back</Button>
      </div>
    </form>
  {/if}
</ExpandingRow>

<style>
  svg { flex:none; width:16px; height:16px; color:var(--tone-tertiary); }
  form { display:grid; grid-template-columns:minmax(0, 1fr); gap:var(--space-3); font:var(--type-row)/1.5 var(--font-ui); overflow-wrap:anywhere; }
  .drop { min-height:80px; padding:var(--space-4); border:1px dashed var(--tone-tertiary); border-radius:var(--radius-md); background:none; color:var(--tone-secondary); font:inherit; cursor:pointer; }
  .drop span { color:var(--tone-primary); text-decoration:underline; text-underline-offset:3px; pointer-events:none; }
  .drop.over { background:var(--cv-accent-wash); color:var(--tone-primary); }
  textarea.settings-input { min-height:155px; }
  label { display:grid; grid-template-columns:auto 1fr; column-gap:var(--space-3); color:var(--tone-tertiary); cursor:pointer; }
  b { color:var(--tone-primary); font-weight:var(--weight-title); }
  input[type="checkbox"] { grid-row:span 2; width:18px; height:18px; margin:2px 0; accent-color:var(--tone-strong); }
  p { margin:0; color:var(--tone-secondary); font-size:var(--type-small); }
  ul { margin:var(--space-1) 0 0; padding-left:1.25em; font:var(--type-small)/1.5 var(--font-mono); color:var(--tone-secondary); }
  p[role="alert"] { color:var(--accent-error); }
</style>

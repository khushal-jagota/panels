<script lang="ts">
  import { createQuery } from "@tanstack/svelte-query";
  import type { WorkingText, WorkingTextChange } from "../../../../server/memory/contracts";
  import { mutateJson } from "../../lib/mutate";
  import { renderMarkdownToElement, serializeMarkdownDomToSource } from "../../lib/markdownPipeline";
  import { queries } from "../../lib/queryCatalogue";
  import { PlannerFetchError } from "../../lib/api";
  import { saveFailureText } from "../../lib/settings/saveFailure";
  import { dayOf } from "../../lib/settings/stageLearning";
  import Button from "../Button.svelte";
  import ChoiceMenu from "../ChoiceMenu.svelte";
  import InlineEdit from "../InlineEdit.svelte";
  import SettingsRow from "../settings/SettingsRow.svelte";
  import SettingsSheet from "../settings/SettingsSheet.svelte";
  import LearnedText from "../settings/workerType/LearnedText.svelte";
  import LockButton from "../settings/workerType/LockButton.svelte";

  /* How the person wants The Boss and the Managers to work with them. */
  const query = createQuery(() => queries.workingTexts());
  const texts = $derived(query.data?.texts ?? []);
  const waiting = $derived(texts.filter(one => one.waiting && !one.locked).length);
  const description = $derived(`A short text for The Boss and your Managers.${!query.data ? "" : !texts.length ? " Your staff has not written one yet." : waiting === 1 ? " One text waits for your yes." : waiting ? ` ${waiting} texts wait for your yes.` : ""}`);
  let sheet: SettingsSheet;
  let busy = $state(false);
  let failure = $state<{ whose: string; text: string } | null>(null);
  /** The older version that is open, by the text that it belongs to. */
  let opened = $state<Record<string, number>>({});

  async function change(whose: string, body: WorkingTextChange): Promise<void> {
    busy = true;
    failure = null;
    try {
      await mutateJson(`/api/memory/working-texts/${encodeURIComponent(whose)}`, { method: "PUT", body });
      delete opened[whose];
    } catch (error) {
      failure = { whose, text: error instanceof PlannerFetchError && error.code === "revision_conflict" ? "Not changed. Your staff wrote a newer text. It is here now." : saveFailureText(error, "Could not change the text.") };
    } finally {
      await query.refetch();
      busy = false;
    }
  }
  async function save(whose: string, text: string, replaces: string): Promise<void> {
    // The editor writes Markdown in its own style. Words that nobody changed stay as they are.
    if (text !== serializeMarkdownDomToSource(renderMarkdownToElement(replaces))) await change(whose, { text, replaces });
  }
  const nameOf = ({ name }: WorkingText) => name === null ? "The Boss and all Managers" : `Only ${name}`;
  const versionName = ({ version, saved_at }: WorkingText["versions"][number]) => `Version ${version}, ${dayOf(saved_at)}`;
  const reasonOf = ({ saved_by, reason }: WorkingText["versions"][number]) => reason ?? (saved_by === "owner" ? "You changed it." : "");
  function waitingNote({ locked, text, waiting }: WorkingText): string {
    const start = locked ? "The text above is locked, so this newer text waits. To use it, unlock the text above."
      : text ? "This newer text waits. If you use it, it takes the place of the text above."
        : "Your staff wrote this text from what you said. Nobody gets it before you use it. Later changes then come by themselves.";
    return `${start} Why: ${waiting?.reason ?? ""}`;
  }
</script>

<SettingsRow label="How your staff works with you" {description} rowId="memory:working-texts">
  {#snippet control()}{#if texts.length}<Button variant={waiting ? "primary" : "ghost"} onclick={() => sheet.open()}>Read</Button>{/if}{/snippet}
</SettingsRow>
<SettingsSheet title="How your staff works with you" wide scrimCancels bind:this={sheet} onCancel={() => void sheet.close()}>
  <p>They get this when a conversation starts, after it is compacted, and when it changes. It gives them no permission.</p>
  {#each texts as one (one.whose)}
    {@const older = one.versions.find(({ version }) => version === opened[one.whose])}
    {@const newest = one.versions[0]}
    <section aria-label={nameOf(one)}>
      <div class="working-head">
        <h3>{nameOf(one)}</h3>
        {#if one.versions.length > 1 && newest}
          <ChoiceMenu label="Version" variant="ghost" options={one.versions.map(item => ({ value: String(item.version), label: versionName(item), note: reasonOf(item) }))}
            value={String(older?.version ?? newest.version)} onchange={value => { opened[one.whose] = Number(value); }} />
        {/if}
        {#if newest}<LockButton locked={one.locked} what={`the text for ${nameOf(one)}`} onchange={locked => void change(one.whose, { locked })} />{/if}
      </div>
      {#if newest}
        <div class="working-text"><InlineEdit value={one.text} markdown multiline ariaLabel={`Text for ${nameOf(one)}`} placeholder="How do you want them to work with you?" onSave={(text, replaced) => save(one.whose, text, replaced)} /></div>
      {/if}
      {#if older && older !== newest}
        {#snippet back()}<Button disabled={busy} onclick={() => void change(one.whose, { back_to: older.version })}>Go back to this version</Button>{/snippet}
        <LearnedText note={`${versionName(older)}. ${reasonOf(older)}`} text={older.text} questions={[]} action={back} />
      {/if}
      {#if one.waiting}
        {@const read = one.waiting}
        {#snippet use()}<Button variant="primary" disabled={busy} onclick={() => void change(one.whose, { use: read })}>Use it</Button>{/snippet}
        <LearnedText note={waitingNote(one)} text={read.text} questions={[]} action={one.locked ? undefined : use} />
      {/if}
      {#if failure?.whose === one.whose}<p class="working-error" role="alert">{failure.text}</p>{/if}
    </section>
  {/each}
  <div class="settings-actions"><Button variant="primary" onclick={() => void sheet.close()}>Done</Button></div>
</SettingsSheet>

<style>
  section { display:grid; grid-template-columns:minmax(0, 1fr); gap:var(--space-2); }
  .working-head { display:flex; flex-wrap:wrap; align-items:center; gap:var(--space-2); min-height:32px; }
  h3 { flex:1 1 14rem; min-width:0; margin:0; color:var(--tone-strong); font-size:var(--type-row); font-weight:500; overflow-wrap:anywhere; }
  .working-text { padding:var(--space-3) var(--space-4); border-radius:var(--radius-md); background:var(--surface-recessed); font-size:var(--type-body); }
  section .working-error { color:var(--accent-error); font-size:var(--type-small); }
</style>

<script lang="ts">
  import { createQuery } from "../../lib/createQuery";
  import type { WorkingText, WorkingTextChange } from "../../../../server/memory/contracts";
  import { changeWorkingText, WORKING_TEXT_NAME } from "../../lib/memory/memory";
  import { renderMarkdownToElement } from "../../lib/markdownPipeline";
  import { serializeMarkdownDomToSource } from "../../lib/markdownSerialize";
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
  const query = createQuery(() => queries.workingText());
  const present = $derived(query.data);
  const newest = $derived(present?.versions[0]);
  const waiting = $derived(present?.waiting);
  const description = $derived(`A short text for The Boss and your Managers.${!present ? "" : waiting && !present.locked ? " One text waits for your yes." : newest ? "" : " Your staff has not written one yet."}`);
  let sheet: SettingsSheet;
  let busy = $state(false);
  let failure = $state("");
  let opened = $state<number | null>(null);
  const older = $derived(present?.versions.find(({ version }) => version === opened && version !== newest?.version));

  async function change(body: WorkingTextChange): Promise<void> {
    busy = true;
    failure = "";
    try {
      await changeWorkingText(body);
      opened = null;
    } catch (error) {
      failure = error instanceof PlannerFetchError && error.code === "revision_conflict" ? "Not changed. Your staff wrote a newer text. It is here now." : saveFailureText(error, "Could not change the text.");
    } finally {
      await query.refetch();
      busy = false;
    }
  }
  async function save(text: string, replaces: string): Promise<void> {
    // The editor writes Markdown in its own style. Words that nobody changed stay as they are.
    if (text !== serializeMarkdownDomToSource(renderMarkdownToElement(replaces))) await change({ text, replaces });
  }
  type Version = WorkingText["versions"][number];
  const versionName = ({ version, saved_at }: Version) => `Version ${version}, ${dayOf(saved_at)}`;
  const reasonOf = ({ saved_by, reason }: Version) => reason ?? (saved_by === "owner" ? "You changed it." : "");
  const waitingNote = $derived(`${present?.locked ? "The text above is locked, so this newer text waits. To use it, unlock the text above."
    : !waiting?.text ? "Your staff wants to take the text above away. It stays until you say yes."
      : present?.text ? "Your staff wrote this newer text. Nobody gets it before you use it. It then takes the place of the text above."
        : "Your staff wrote this text. Nobody gets it before you use it."} Why: ${waiting?.reason ?? ""}`);
</script>

<SettingsRow label={WORKING_TEXT_NAME} {description} rowId="memory:working-text">
  {#snippet control()}{#if newest || waiting}<Button variant={waiting && !present?.locked ? "primary" : "ghost"} onclick={() => sheet.open()}>Read</Button>{/if}{/snippet}
</SettingsRow>
<SettingsSheet title={WORKING_TEXT_NAME} wide scrimCancels bind:this={sheet} onCancel={() => void sheet.close()}>
  <p>The Boss and all Managers get this when a conversation starts, after it is compacted, and when it changes. The first text waits for your yes, here and in Review. Later texts come by themselves. One then waits for you only if it goes against your own edit, or if you went back to an older version.</p>
  {#if present && newest}
    <div class="working-head">
      {#if present.versions.length > 1}
        <ChoiceMenu label="Version" variant="ghost" options={present.versions.map(item => ({ value: String(item.version), label: versionName(item), note: reasonOf(item) }))}
          value={String(older?.version ?? newest.version)} onchange={value => { opened = Number(value); }} />
      {/if}
      <LockButton locked={present.locked} what="the text" onchange={locked => void change({ locked })} />
    </div>
    <div class="working-text"><InlineEdit value={present.text} markdown multiline ariaLabel="Text for The Boss and all Managers" placeholder="How do you want them to work with you?" onSave={save} /></div>
  {/if}
  {#if older}
    {#snippet back()}<Button disabled={busy} onclick={() => void change({ back_to: older.version })}>Go back to this version</Button>{/snippet}
    <LearnedText note={`${versionName(older)}. ${reasonOf(older)}`} text={older.text} questions={[]} action={back} />
  {/if}
  {#if waiting}
    {@const read = waiting}
    {#snippet use()}<Button variant="primary" disabled={busy} onclick={() => void change({ use: read })}>{read.text ? "Use it" : "Take it away"}</Button>{/snippet}
    <LearnedText note={waitingNote} text={read.text} questions={[]} action={present?.locked ? undefined : use} />
  {/if}
  {#if failure}<div class="working-error" role="alert">{failure}</div>{/if}
  <div class="settings-actions"><Button variant="primary" onclick={() => void sheet.close()}>Done</Button></div>
</SettingsSheet>

<style>
  .working-head { display:flex; flex-wrap:wrap; align-items:center; justify-content:flex-end; gap:var(--space-2); min-height:32px; }
  .working-text { padding:var(--space-3) var(--space-4); border-radius:var(--radius-md); background:var(--surface-recessed); font-size:var(--type-body); }
  .working-error { color:var(--accent-error); font-size:var(--type-small); }
</style>

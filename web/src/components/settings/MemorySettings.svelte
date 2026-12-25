<script lang="ts">
  import { createQuery } from "@tanstack/svelte-query";
  import { NIGHT_INTERVALS, type MemoryChoices, type NightInterval } from "../../../../server/memory/contracts";
  import { queries } from "../../lib/queryCatalogue";
  import { settingsHref } from "../../lib/settings/address";
  import { saveFailureText } from "../../lib/settings/saveFailure";
  import { allowRemoval, firstModels, MEMORY_NAME, modelOf, saveMemory, tryMemoryAgain, withModel, type ChosenModels, type MemorySize } from "../../lib/memory/memory";
  import { formatTokens } from "../../lib/usage/usageFormat";
  import AgentMark from "../AgentMark.svelte";
  import Button from "../Button.svelte";
  import ChoiceMenu from "../ChoiceMenu.svelte";
  import SegmentedControl from "../SegmentedControl.svelte";
  import SettingsPage from "./SettingsPage.svelte";
  import SettingsRead from "./SettingsRead.svelte";
  import SettingsRow from "./SettingsRow.svelte";
  import SettingsSection from "./SettingsSection.svelte";
  import SettingsSheet from "./SettingsSheet.svelte";
  import SettingsSwitchRow from "./SettingsSwitchRow.svelte";

  const INTERVALS: Record<NightInterval, string> = { 1: "Every night", 2: "Every second night", 7: "Once a week" };
  const PERIODS = [{ value: "day", label: "24h" }, { value: "week", label: "7d" }, { value: "month", label: "30d" }, { value: "quarter", label: "90d" }] as const;
  const NOT_SAVED = "Could not save. Regular Staff did not change this setting.";
  const KEY_USE = "Finds pages by meaning, not only by words. It sends the text of the memory to Voyage, which charges for it.";

  const memory = createQuery(() => queries.memory());
  const tokens = createQuery(() => ({ ...queries.memoryTokens(), enabled: memory.data?.activity === "on" }));
  const view = $derived(memory.data);
  const agents = $derived(view?.agents ?? []);
  const choices = $derived(view?.choices ?? null);
  /** A choice that is not saved yet: the setup, or an agent that still needs its second model. */
  let draft = $state<ChosenModels | null>(null);
  const models = $derived<ChosenModels | null>(draft
    ?? (choices?.backend_key ? { backend_key: choices.backend_key, small_model: choices.small_model, middle_model: choices.middle_model } : firstModels(agents)));
  const complete = (chosen: ChosenModels | null) => chosen !== null && modelOf(agents, chosen, "small") !== null && modelOf(agents, chosen, "middle") !== null;

  let key = $state("");
  let saving = $state(false);
  let error = $state<string | null>(null);
  let modelError = $state<string | null>(null);
  let period = $state<string | null>("week");

  async function save(change: Partial<MemoryChoices>, searchKey?: string | null): Promise<void> {
    const next = { enabled: true, only_my_taste: false, days_between_nights: 1, ...choices, ...models, ...change,
      time_zone: Intl.DateTimeFormat().resolvedOptions().timeZone } as MemoryChoices;
    await saveMemory(next, searchKey);
    await memory.refetch();
  }
  async function turnOn(): Promise<void> {
    saving = true;
    error = null;
    try { await save({}, key.trim() || undefined); draft = null; key = ""; }
    catch (failure) { error = saveFailureText(failure, "Could not turn it on."); }
    finally { saving = false; }
  }
  async function chooseModel(size: MemorySize, value: string): Promise<void> {
    const at = value.indexOf("|");
    const next = withModel(agents, models!, size, value.slice(0, at), value.slice(at + 1));
    draft = next;
    modelError = null;
    if (choices === null || !complete(next)) return;
    try { await save({}); }
    catch (failure) { modelError = saveFailureText(failure, "Could not save. Regular Staff did not change the model."); }
    draft = null;
  }
  let intervalError = $state<string | null>(null);
  async function chooseInterval(value: string): Promise<void> {
    intervalError = null;
    try { await save({ days_between_nights: Number(value) as NightInterval }); } catch (failure) { intervalError = saveFailureText(failure, NOT_SAVED); }
  }
  let trying = $state(false);
  async function tryAgain(ask = tryMemoryAgain): Promise<void> {
    trying = true;
    error = null;
    try { await ask(); await memory.refetch(); }
    catch (failure) { error = saveFailureText(failure, "Could not try again."); }
    finally { trying = false; }
  }

  let keySheet: SettingsSheet;
  let keyError = $state<string | null>(null);
  function openKey(): void { key = ""; keyError = null; keySheet.open(); }
  async function saveKey(value: string | null): Promise<void> {
    saving = true;
    keyError = null;
    try { await save({}, value); await keySheet.close(); }
    catch (failure) { keyError = saveFailureText(failure, "Could not save the key."); }
    finally { saving = false; }
  }

  const options = $derived(agents.flatMap(agent => agent.models.map(model => ({ value: `${agent.backend_key}|${model.model_id}`, label: model.display_name }))));
  const shownModel = (size: MemorySize) => {
    const model = models && modelOf(agents, models, size);
    return model ? `${models!.backend_key}|${model}` : "";
  };
  const withNone = (size: MemorySize) => shownModel(size) ? options : [{ value: "", label: "Choose a model" }, ...options];
  const PROBLEMS = {
    not_in_package: ["this installation does not have its programs.", ""],
    no_model: ["its agent has no model for this.", "Choose two models here. Regular Staff still searches and saves what it knows."],
    did_not_start: ["it could not start.", "Regular Staff tries again each minute."],
    night_failed: ["the last night did not finish.", "It runs again next night. Your agent can be at its usage limit."],
  } as const;
</script>

{#snippet agentIcon(value: string)}{#if value}<AgentMark backend={value.slice(0, value.indexOf("|"))} />{/if}{/snippet}
{#snippet modelRow(size: MemorySize, label: string, description: string)}
  <SettingsRow {label} {description} rowId={`memory:${size}`} error={size === "middle" ? modelError : null}>
    {#snippet control()}<ChoiceMenu {label} variant="ghost" icon={agentIcon} options={withNone(size)} value={shownModel(size)} onchange={value => void chooseModel(size, value)} />{/snippet}
  </SettingsRow>
{/snippet}
{#snippet modelRows()}
  {@render modelRow("small", "Small model", "Takes the notes.")}
  {@render modelRow("middle", "Middle model", "Writes the pages.")}
{/snippet}

<SettingsPage title={MEMORY_NAME}>
  {#snippet actions()}
    {#if view?.available && choices === null && agents.length}<Button variant="primary" disabled={saving || !complete(models)} onclick={() => void turnOn()}>Turn on</Button>{/if}
  {/snippet}
  <SettingsRead error={memory.error} hasData={view !== undefined} onRetry={() => memory.refetch()} loadingText="Loading…">
    {#if !view?.available}
      <SettingsSection first><p class="settings-none">This installation does not have the programs for this.</p></SettingsSection>
    {:else if agents.length === 0 && choices === null}
      <SettingsSection first><p class="settings-none">The machine that runs Regular Staff has no agent for this. Add one there under <a href={settingsHref("backends")}>Backends</a>.</p></SettingsSection>
    {:else if choices === null}
      <p class="memory-intro">Your staff remembers what you like and what you do not like.</p>
      {#if error}<p class="memory-error" role="alert">{error}</p>{/if}
      <SettingsSection title="Models" first>{@render modelRows()}</SettingsSection>
      <SettingsSection>
        <SettingsRow label="Key for better search" tag="Optional" description={KEY_USE} stack>
          {#snippet control()}<input class="settings-input memory-key" aria-label="Key for better search" placeholder="Voyage key" type="password" autocomplete="off" bind:value={key} />{/snippet}
        </SettingsRow>
      </SettingsSection>
    {:else}
      {#if view.problem}
        {@const problem = view.problem}
        <SettingsSection first>
          <SettingsRow danger role="alert" {error}
            label={`Learning has stopped: ${problem.kind === "signed_out" ? `${problem.agent_label} is signed out.` : PROBLEMS[problem.kind][0]}`}>
            {#snippet description()}{#if problem.kind === "signed_out"}Sign in under <a href={settingsHref("backends")}>Backends</a>, then try again.{:else}{PROBLEMS[problem.kind][1]}{/if}{/snippet}
            {#snippet control()}{#if problem.kind !== "not_in_package"}<Button disabled={trying} onclick={() => void tryAgain()}>Try again</Button>{/if}{/snippet}
          </SettingsRow>
        </SettingsSection>
      {/if}
      {#if view.learning.set_aside > 0 || view.learning.first_removal}
        <SettingsSection first={!view.problem}>
          {#if view.learning.set_aside > 0}
            <SettingsRow label={view.learning.set_aside === 1 ? "One note could not be read" : `${view.learning.set_aside} notes could not be read`} description="Regular Staff tried five times. Nothing is lost." rowId="memory:set-aside" error={view.problem ? null : error}>
              {#snippet control()}<Button disabled={trying} onclick={() => void tryAgain()}>Try again</Button>{/snippet}
            </SettingsRow>
          {/if}
          {#if view.learning.first_removal}
            <SettingsRow label="Remove weak ideas" description="Once a month, your staff removes ideas that say nothing. This is a test on a few of them. It can bring each one back." rowId="memory:removal">
              {#snippet control()}<Button disabled={trying} onclick={() => void tryAgain(allowRemoval)}>Yes, remove</Button>{/snippet}
              {#snippet after()}<pre class="memory-removal">{view.learning.first_removal}</pre>{/snippet}
            </SettingsRow>
          {/if}
        </SettingsSection>
      {/if}
      <SettingsSection first={!view.problem && !view.learning.set_aside && !view.learning.first_removal}>
        <SettingsSwitchRow label="Learn from my work" rowId="memory:on" checked={choices.enabled} save={enabled => save({ enabled })} />
        <SettingsSwitchRow label="Only my taste" description="Learns about you, and not about how jobs are done." rowId="memory:taste" checked={choices.only_my_taste} save={only_my_taste => save({ only_my_taste })} />
      </SettingsSection>
      <SettingsSection>
        {@render modelRows()}
        <SettingsRow label="Key for better search" rowId="memory:key">
          {#snippet control()}<Button variant="ghost" onclick={openKey}>{view.search_key_saved ? "Change key" : "Add key"}</Button>{/snippet}
        </SettingsRow>
        <SettingsRow label="How often it runs" description="Regular Staff picks a quiet time." rowId="memory:interval" error={intervalError}>
          {#snippet control()}<ChoiceMenu label="How often it runs" variant="ghost" options={NIGHT_INTERVALS.map(days => ({ value: String(days), label: INTERVALS[days] }))}
            value={String(choices.days_between_nights)} onchange={value => void chooseInterval(value)} />{/snippet}
        </SettingsRow>
      </SettingsSection>
      <SettingsSection title="Tokens">
        {#snippet action()}<SegmentedControl name="Token period" options={[...PERIODS]} bind:value={period} />{/snippet}
        <div class="memory-tokens" data-memory-tokens>
          {#if tokens.data?.tokens && view.activity === "on"}<strong>{formatTokens(tokens.data.tokens[period as "day"])}</strong>{/if}
          <span>{view.activity === "on" ? "Not part of your normal usage. Failed calls and search are not counted." : choices.enabled ? "The count shows when it has started." : "The count shows when it is on."}</span>
        </div>
      </SettingsSection>
    {/if}
  </SettingsRead>
</SettingsPage>

<SettingsSheet title="Key for better search" bind:this={keySheet} onCancel={() => { if (!saving) void keySheet.close(); }}>
  <p>{KEY_USE}</p>
  <form class="settings-form" onsubmit={event => { event.preventDefault(); void saveKey(key.trim()); }}>
    <input class="settings-input" aria-label="Voyage key" placeholder="Voyage key" type="password" autocomplete="off" bind:value={key} />
    {#if keyError}<p class="memory-error" role="alert">{keyError}</p>{/if}
    <div class="settings-actions">
      {#if view?.search_key_saved}<Button variant="ghost" type="button" disabled={saving} onclick={() => void saveKey(null)}>Remove key</Button>{/if}
      <Button variant="ghost" type="button" disabled={saving} onclick={() => void keySheet.close()}>Cancel</Button>
      <Button variant="primary" type="submit" disabled={saving || !key.trim()}>Save</Button>
    </div>
  </form>
</SettingsSheet>

<style>
  .memory-intro { margin:calc(-1 * var(--space-2)) 0 var(--space-5); color:var(--tone-secondary); }
  .memory-key { width:200px; }
  .memory-error { margin:0 0 var(--space-3); color:var(--accent-error); font-size:var(--type-small); }
  .memory-removal { margin:0; color:var(--tone-secondary); font:inherit; font-size:var(--type-small); white-space:pre-wrap; overflow-wrap:anywhere; }
  .memory-tokens { display:grid; gap:2px; padding:var(--page-card-pad); }
  .memory-tokens strong { color:var(--tone-strong); font-size:var(--page-reading); font-weight:var(--weight-page-title); line-height:1.2; font-variant-numeric:tabular-nums; }
  .memory-tokens span { color:var(--tone-tertiary); font-size:var(--type-small); }
  @media (max-width:720px) { .memory-key { width:100%; } }
</style>

<script lang="ts">
  import { createQuery } from "@tanstack/svelte-query";
  import { NIGHT_INTERVALS, type MemoryProblem, type NightInterval } from "../../../../server/memory/contracts";
  import { queries } from "../../lib/queryCatalogue";
  import { settingsHref } from "../../lib/settings/address";
  import { saveFailureText } from "../../lib/settings/saveFailure";
  import { allowRemoval, freeRam, MEMORY_NAME, readNotesAgain, saveMemory, searchKeyFailure, searchService, SETUP_HREF, setupFailure, setupState, tryMemoryAgain,
    type ModelChoice, type MemoryChoices, type ModelUse, type SearchKey, type SearchServiceId } from "../../lib/memory/memory";
  import { formatTokens } from "../../lib/usage/usageFormat";
  import Button from "../Button.svelte";
  import ChoiceMenu from "../ChoiceMenu.svelte";
  import LessonsNotUsed from "../memory/LessonsNotUsed.svelte";
  import MemoryModelRow from "../memory/MemoryModelRow.svelte";
  import SearchServices from "../memory/SearchServices.svelte";
  import SegmentedControl from "../SegmentedControl.svelte";
  import MemorySources from "../memory/MemorySources.svelte";
  import StageMark from "../StageMark.svelte";
  import SettingsPage from "./SettingsPage.svelte";
  import SettingsRead from "./SettingsRead.svelte";
  import SettingsRow from "./SettingsRow.svelte";
  import SettingsSection from "./SettingsSection.svelte";
  import SettingsSheet from "./SettingsSheet.svelte";
  import SettingsSwitchRow from "./SettingsSwitchRow.svelte";

  const INTERVALS: Record<NightInterval, string> = { 1: "Every night", 2: "Every second night", 7: "Once a week" };
  const PERIODS = [{ value: "day", label: "24h" }, { value: "week", label: "7d" }, { value: "month", label: "30d" }, { value: "quarter", label: "90d" }] as const;
  const NOT_SAVED = "Could not save. Regular Staff did not change this setting.";

  const memory = createQuery(() => queries.memory());
  const tokens = createQuery(() => ({ ...queries.memoryTokens(), enabled: memory.data?.activity === "on" }));
  const view = $derived(memory.data);
  const choices = $derived(view?.choices ?? null);
  const setup = $derived(view ? setupState(view) : null);

  async function save(change: Partial<MemoryChoices>, searchKey?: SearchKey | null): Promise<void> {
    await saveMemory(view, change, searchKey);
    await memory.refetch();
  }
  let modelError = $state<{ use: ModelUse; text: string } | null>(null);
  async function chooseModel(use: ModelUse, chosen: ModelChoice): Promise<void> {
    modelError = null;
    try { await save({ [`${use}_model`]: chosen }); }
    catch (failure) { modelError = { use, text: saveFailureText(failure, "Could not save. Regular Staff did not change the model.") }; }
  }
  let intervalError = $state<string | null>(null);
  async function chooseInterval(value: string): Promise<void> {
    intervalError = null;
    try { await save({ days_between_nights: Number(value) as NightInterval }); } catch (failure) { intervalError = saveFailureText(failure, NOT_SAVED); }
  }
  let period = $state<string | null>("week");
  let trying = $state(false);
  const REQUESTS = {
    all: { ask: tryMemoryAgain, refused: "Could not try again." },
    notes: { ask: readNotesAgain, refused: "Could not try again." },
    removal: { ask: allowRemoval, refused: "Could not start this. Nothing is removed." },
  } as const;
  let requestError = $state<{ row: keyof typeof REQUESTS; text: string } | null>(null);
  const errorOf = (row: keyof typeof REQUESTS) => requestError?.row === row ? requestError.text : null;
  async function send(row: keyof typeof REQUESTS): Promise<void> {
    trying = true;
    requestError = null;
    try { await REQUESTS[row].ask(); await memory.refetch(); }
    catch (failure) { requestError = { row, text: saveFailureText(failure, REQUESTS[row].refused) }; }
    finally { trying = false; }
  }

  let keySheet: SettingsSheet;
  let service = $state<SearchServiceId>("voyage");
  let key = $state("");
  let saving = $state(false);
  let keyError = $state<string | null>(null);
  const savedService = $derived(view?.search_service ? searchService(view.search_service) : null);
  const serviceName = $derived(searchService(service).name);
  function openKey(): void { service = savedService?.id ?? "voyage"; key = ""; keyError = null; keySheet.open(); }
  async function saveKey(value: SearchKey | null): Promise<void> {
    saving = true;
    keyError = null;
    try { await save({}, value); await keySheet.close(); }
    catch (failure) { keyError = searchKeyFailure(failure); }
    finally { saving = false; }
  }
  const PROBLEMS = {
    not_in_package: ["this installation does not have its programs.", ""],
    disk_is_full: ["the disk of the home machine is almost full.", "The memory needs 1 GB of free space. Regular Staff tries again each minute."],
    no_model: ["its agent has no model for this.", "Choose two models here. Regular Staff still searches and saves what it knows."],
      } as const;
  const day = (time: string) => new Date(time).toLocaleDateString("en-GB", { day: "numeric", month: "long" });
  function problemText(problem: Exclude<MemoryProblem, { kind: "did_not_answer" }>): readonly [string, string] {
    switch (problem.kind) {
      case "signed_out": return [`Learning has stopped: ${problem.agent_label} is signed out.`, ""];
      case "did_not_start": return [problem.copied_at === null ? "Learning has stopped: it could not start." : `Learning has stopped: the copy of the memory from ${day(problem.copied_at)} did not load.`, "Regular Staff tries again each minute."];
      case "too_little_ram": return ["Learning has stopped: the home machine has too little free memory (RAM).", `${freeRam(problem)} Regular Staff tries again each minute. Your notes are safe.`];
      case "old_copy": return [problem.copied_at === null ? "The backup has no copy of the memory yet." : `The backup has an older copy of the memory, from ${day(problem.copied_at)}.`, choices?.enabled ? "The memory itself works. The next backup tries again." : "A new copy needs the memory on."];
      case "night_failed": return ["The last night did not finish.", "It runs again at its next time. Your agent can be at its usage limit."];
      default: return [`Learning has stopped: ${PROBLEMS[problem.kind][0]}`, PROBLEMS[problem.kind][1]];
    }
  }
</script>

<SettingsPage title={MEMORY_NAME}>
  <SettingsRead error={memory.error} hasData={view !== undefined} onRetry={() => memory.refetch()} loadingText="Loading…">
    {#if !view?.available}
      <SettingsSection first><p class="settings-none">This installation does not have the programs for this.</p></SettingsSection>
    {:else if view.agents.length === 0 && choices === null}
      <SettingsSection first><p class="settings-none">The machine that runs Regular Staff has no agent for this. Add one there under <a href={settingsHref("backends")}>Backends</a>.</p></SettingsSection>
    {:else if choices === null || setup === "unfinished" || setup === "failed"}
      <SettingsSection first>
        {#if setup === "failed"}
          <SettingsRow label="It did not turn on" description={setupFailure(view.problem)}>{#snippet control()}<Button variant="primary" href={SETUP_HREF}>Open</Button>{/snippet}</SettingsRow>
        {:else if setup === "unfinished"}
          <SettingsRow label="Setup is not finished" description="Nothing is read yet.">{#snippet control()}<Button variant="primary" href={SETUP_HREF}>Continue</Button>{/snippet}</SettingsRow>
        {:else}
          <SettingsRow label="Give your staff a memory" description="It remembers what you like, so you do not have to say it twice.">{#snippet control()}<Button variant="primary" href={SETUP_HREF}>Set up</Button>{/snippet}</SettingsRow>
        {/if}
      </SettingsSection>
    {:else}
      {#if view.problem && view.problem.kind !== "did_not_answer"}
        {@const problem = view.problem}
        <SettingsSection first>
          <SettingsRow danger role="alert" error={errorOf("all")}
            label={problemText(problem)[0]}>
            {#snippet description()}{#if problem.kind === "signed_out"}Sign in under <a href={settingsHref("backends")}>Backends</a>, then try again.{:else}{problemText(problem)[1]}{/if}{/snippet}
            {#snippet control()}{#if problem.kind !== "not_in_package" && problem.kind !== "old_copy"}<Button disabled={trying} onclick={() => void send("all")}>Try again</Button>{/if}{/snippet}
          </SettingsRow>
        </SettingsSection>
      {/if}
      {#if view.learning.set_aside > 0 || view.learning.first_removal}
        <SettingsSection first={!view.problem}>
          {#if view.learning.set_aside > 0}
            <SettingsRow label={view.learning.set_aside === 1 ? "One piece of learning failed" : `${view.learning.set_aside} pieces of learning failed`} description="Regular Staff tried five times. Nothing is lost." rowId="memory:set-aside" error={errorOf("notes")}>
              {#snippet control()}<Button disabled={trying} onclick={() => void send("notes")}>Try again</Button>{/snippet}
            </SettingsRow>
          {/if}
          {#if view.learning.first_removal}
            <SettingsRow label="Remove weak ideas" description="Once a month, your staff removes ideas that say nothing. This list is a test on a few of them. Your yes counts for all weak ideas, also in later months." rowId="memory:removal" error={errorOf("removal")}>
              {#snippet control()}<Button disabled={trying} onclick={() => void send("removal")}>Yes, remove</Button>{/snippet}
              {#snippet after()}<pre class="memory-removal">{view.learning.first_removal}</pre>{/snippet}
            </SettingsRow>
          {/if}
        </SettingsSection>
      {/if}
      <SettingsSection first={!view.problem && !view.learning.set_aside && !view.learning.first_removal}>
        {#if setup === "starting" || view.activity === "starting"}<SettingsRow label={setup === "starting" ? "Turning on" : "Starting"}>{#snippet control()}<StageMark state="current-running" aria-hidden="true" />{/snippet}</SettingsRow>{/if}
        <SettingsSwitchRow label="Learn from my work" description="Off stops the whole memory. Your staff then cannot search it. What it has stays." rowId="memory:on" checked={choices.enabled} save={enabled => save({ enabled })} />
        <SettingsSwitchRow label="Only my taste" description="Makes no lessons about jobs and does not change the guidance. It still keeps notes of finished work." rowId="memory:taste" checked={choices.only_my_taste} save={only_my_taste => save({ only_my_taste })} />
      </SettingsSection>
      <MemorySources />
      <SettingsSection title="What your staff gets without a search">
        <SettingsSwitchRow label="At the start" description="When a conversation starts, and after it is compacted." rowId="memory:start" checked={choices.brings_at_start} save={brings_at_start => save({ brings_at_start })} />
        <SettingsSwitchRow label="With each message" description="Up to three pages that fit the message. Each page comes once." rowId="memory:messages" checked={choices.brings_with_messages} save={brings_with_messages => save({ brings_with_messages })} />
      </SettingsSection>
      <SettingsSection>
        {#each ["notes", "memory"] as const as use (use)}
          <MemoryModelRow {use} {view} error={modelError?.use === use ? modelError.text : null} onchoose={chosen => void chooseModel(use, chosen)} />
        {/each}
        <SettingsRow label="Key for better search" rowId="memory:key" error={view.search_key_refused && savedService ? `${savedService.name} refused the last search. The key can be wrong, or the account has no credit. Until it works again, your staff searches by exact words.` : null}>
          {#snippet control()}<Button variant="ghost" onclick={openKey}>{savedService ? "Change key" : "Add key"}</Button>{/snippet}
        </SettingsRow>
        <SettingsRow label="How often the night runs" description="Regular Staff picks a quiet time. Your staff still learns from finished work each day." rowId="memory:interval" error={intervalError}>
          {#snippet control()}<ChoiceMenu label="How often the night runs" variant="ghost" options={NIGHT_INTERVALS.map(days => ({ value: String(days), label: INTERVALS[days] }))}
            value={String(choices.days_between_nights)} onchange={value => void chooseInterval(value)} />{/snippet}
        </SettingsRow>
        <SettingsSwitchRow label="Suggest claims" description="After each night it lists who believes what, and how sure they are. A claim counts only after you accept it in Review. Uses more tokens." rowId="memory:claims" checked={choices.suggests_claims} save={suggests_claims => save({ suggests_claims })} />
        <LessonsNotUsed />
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
  <SearchServices {service} onchange={next => { service = next; key = ""; keyError = null; }} />
  <p>Finds pages by meaning, not only by words. It sends the text of the memory to {serviceName}, which can charge for it.</p>
  {#if savedService && savedService.id !== service}<p>When you change the service, all pages are sent to {serviceName} once. It can charge for that.</p>{/if}
  <form class="settings-form" onsubmit={event => { event.preventDefault(); void saveKey({ service, key: key.trim() }); }}>
    <input class="settings-input" aria-label={`${serviceName} key`} placeholder={`${serviceName} key`} type="password" autocomplete="off" bind:value={key} />
    {#if keyError}<p class="memory-error" role="alert">{keyError}</p>{/if}
    <div class="settings-actions">
      {#if savedService}<Button variant="ghost" type="button" disabled={saving} onclick={() => void saveKey(null)}>Remove key</Button>{/if}
      <Button variant="ghost" type="button" disabled={saving} onclick={() => void keySheet.close()}>Cancel</Button>
      <Button variant="primary" type="submit" disabled={saving || !key.trim()}>Save</Button>
    </div>
  </form>
</SettingsSheet>

<style>
  .memory-error { margin:0 0 var(--space-3); color:var(--accent-error); font-size:var(--type-small); }
  .memory-removal { margin:0; color:var(--tone-secondary); font:inherit; font-size:var(--type-small); white-space:pre-wrap; overflow-wrap:anywhere; }
  .memory-tokens { display:grid; gap:2px; padding:var(--page-card-pad); }
  .memory-tokens strong { color:var(--tone-strong); font-size:var(--page-reading); font-weight:var(--weight-page-title); line-height:1.2; font-variant-numeric:tabular-nums; }
  .memory-tokens span { color:var(--tone-tertiary); font-size:var(--type-small); }
</style>

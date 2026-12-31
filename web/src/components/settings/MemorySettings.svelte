<script lang="ts">
  import { kept } from "../../lib/keptPage.svelte";
  import { createQuery } from "@tanstack/svelte-query";
  import { NIGHT_INTERVALS, type NightInterval } from "../../../../server/memory/contracts";
  import { queries } from "../../lib/queryCatalogue";
  import { settingsHref } from "../../lib/settings/address";
  import { saveFailureText } from "../../lib/settings/saveFailure";
  import { allowRemoval, MEMORY_NAME, readNotesAgain, saveMemory, searchKeyFailure, searchService, SETUP_HREF, setupState, tryMemoryAgain,
    downloadWords, type ModelChoice, type MemoryChoices, type ModelUse, type SearchKey, type SearchServiceId } from "../../lib/memory/memory";
  import { formatTokens } from "../../lib/usage/usageFormat";
  import Button from "../Button.svelte";
  import ChoiceMenu from "../ChoiceMenu.svelte";
  import LessonsNotUsed from "../memory/LessonsNotUsed.svelte";
  import PastWork from "../memory/PastWork.svelte";
  import MemoryModelRow from "../memory/MemoryModelRow.svelte";
  import WorkingText from "../memory/WorkingText.svelte";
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
  const period = kept<string | null>("period", "week");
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
          <SettingsRow label="It did not turn on" description={view.problem?.setup_text}>{#snippet control()}<Button variant="primary" href={SETUP_HREF}>Open</Button>{/snippet}</SettingsRow>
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
            label={problem.title}>
            {#snippet description()}{#each problem.text.split("Backends") as part, index (index)}{#if index}<a href={settingsHref("backends")}>Backends</a>{/if}{part}{/each}{/snippet}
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
        {#if setup === "starting" || view.activity === "starting"}<SettingsRow label={view.programs_download?.downloaded_bytes != null ? downloadWords(view)! : setup === "starting" ? "Turning on" : "Starting"}>{#snippet control()}<StageMark state="current-running" aria-hidden="true" />{/snippet}</SettingsRow>{/if}
        <SettingsSwitchRow label="Learn from my work" description="Off stops the whole memory. Your staff then cannot search it. What it has stays." rowId="memory:on" checked={choices.enabled} save={enabled => save({ enabled })} />
        <SettingsSwitchRow label="Save during chats" description="Your staff can remember important facts, preferences and decisions as you speak. Turning this off keeps past saves and learning from finished work." rowId="memory:chat" checked={choices.saves_during_chat} save={saves_during_chat => save({ saves_during_chat })} />
        <SettingsSwitchRow label="Only my taste" description="Makes no lessons about jobs and does not change the guidance. It still keeps notes of finished work." rowId="memory:taste" checked={choices.only_my_taste} save={only_my_taste => save({ only_my_taste })} />
        <WorkingText />
      </SettingsSection>
      {#if choices.enabled && view.past?.length}<PastWork loads={view.past} refresh={() => memory.refetch()} />{/if}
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
        {#if view.browser && (view.browser.downloaded || view.browser.state === "downloading" || view.browser.reason)}
          {@const browser = view.browser}
          {@const sizeText = browser.bytes > 0 ? `${Math.max(1, Math.round(browser.bytes / 1e6))} MB` : null}
          <SettingsRow
            label="Browser for web links"
            rowId="memory:browser"
            danger={browser.state === "unavailable"}
            description={browser.state === "downloading" && browser.download
              ? `Downloading a browser for web links, ${Math.floor((browser.download.downloaded_bytes / Math.max(1, browser.download.total_bytes)) * 100)}%.`
              : browser.state === "downloading"
                ? "Downloading a browser for web links."
                : browser.state === "unavailable" && browser.install_command
                  ? "Some web pages cannot be read yet. Run this command on the machine:"
                  : browser.state === "unavailable"
                    ? (browser.reason ?? "Some web pages cannot be read yet.")
                    : sizeText
                      ? `Reads pages that need a browser. ${sizeText}, removed with the memory.`
                      : "Reads pages that need a browser. Removed with the memory."}
          >
            {#snippet control()}{#if browser.state === "downloading"}<StageMark state="current-running" aria-hidden="true" />{/if}{/snippet}
            {#snippet after()}{#if browser.state === "unavailable" && browser.install_command}<pre class="memory-browser-cmd">{browser.install_command}</pre>{/if}{/snippet}
          </SettingsRow>
        {/if}
        <SettingsRow label="How often the night runs" description="Regular Staff picks a quiet time. Your staff still learns from finished work each day." rowId="memory:interval" error={intervalError}>
          {#snippet control()}<ChoiceMenu label="How often the night runs" variant="ghost" options={NIGHT_INTERVALS.map(days => ({ value: String(days), label: INTERVALS[days] }))}
            value={String(choices.days_between_nights)} onchange={value => void chooseInterval(value)} />{/snippet}
        </SettingsRow>
        <SettingsSwitchRow label="Suggest claims" description="After each night it lists who believes what, and how sure they are. A claim counts only after you accept it in Review. Uses more tokens." rowId="memory:claims" checked={choices.suggests_claims} save={suggests_claims => save({ suggests_claims })} />
        {#if choices.enabled}<LessonsNotUsed />{/if}
      </SettingsSection>
      <SettingsSection title="Tokens">
        {#snippet action()}<SegmentedControl name="Token period" options={[...PERIODS]} bind:value={period.value} />{/snippet}
        <div class="memory-tokens" data-memory-tokens>
          {#if tokens.data?.tokens && view.activity === "on"}<strong>{formatTokens(tokens.data.tokens[period.value as "day"])}</strong>{/if}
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
  .memory-browser-cmd { margin:0; padding:var(--space-2); border-radius:6px; background:var(--surface-sunken, var(--surface-subtle)); color:var(--tone-strong); font-family:var(--font-mono, monospace); font-size:var(--type-small); white-space:pre-wrap; overflow-wrap:anywhere; }
  .memory-tokens { display:grid; gap:2px; padding:var(--page-card-pad); }
  .memory-tokens strong { color:var(--tone-strong); font-size:var(--page-reading); font-weight:var(--weight-page-title); line-height:1.2; font-variant-numeric:tabular-nums; }
  .memory-tokens span { color:var(--tone-tertiary); font-size:var(--type-small); }
</style>

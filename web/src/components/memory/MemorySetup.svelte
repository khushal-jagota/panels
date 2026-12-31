<script lang="ts">
  import { replaceAddress } from "../../lib/pageMove/visit";
  /** The first setup of self-improving staff, in the right pane. The server keeps the step and the choices, so the person can leave. */
  import { useQueryClient } from "@tanstack/svelte-query";
  import { createQuery } from "../../lib/createQuery";
  import { untrack } from "svelte";
  import { askForSignIn } from "../../lib/conversation/signInRequest";
  import { modelDisplayName } from "../../lib/conversation/composer";
  import { chosenModel, downloadWords, modelIdOf, saveMemory, searchKeyFailure, searchService, setupState, SETUP_STEPS, signedOutAgents,
    type MemoryChoices, type MemoryView, type ModelUse, type SearchKey, type SearchServiceId, type SetupStep } from "../../lib/memory/memory";
  import { learnsFrom, WHAT_IT_LEARNS } from "../../lib/memory/sources";
  import { queries } from "../../lib/queryCatalogue";
  import { settingsHref } from "../../lib/settings/address";
  import { saveFailureText } from "../../lib/settings/saveFailure";
  import Button from "../Button.svelte";
  import OfficeStep from "../office/OfficeStep.svelte";
  import SettingsRead from "../settings/SettingsRead.svelte";
  import SettingsRow from "../settings/SettingsRow.svelte";
  import LearnCards from "./LearnCards.svelte";
  import MemoryModelRow from "./MemoryModelRow.svelte";
  import MemoryRoom from "./MemoryRoom.svelte";
  import MemorySources from "./MemorySources.svelte";
  import SearchKeySteps from "./SearchKeySteps.svelte";

  const memory = createQuery(() => queries.memory());
  const sources = createQuery(() => queries.memorySources());
  const accounts = $derived(learnsFrom(sources.data, memory.data?.mac_sources));
  const client = useQueryClient();
  /** What the person chose here. It shows at once, before the server has it. */
  let edits = $state<Pick<Partial<MemoryChoices>, "only_my_taste" | "notes_model" | "memory_model">>({});
  const view = $derived<MemoryView | undefined>(memory.data?.choices ? { ...memory.data, choices: { ...memory.data.choices, ...edits } } : memory.data);
  const setup = $derived(view ? setupState(view) : null);
  const step = $derived<SetupStep>(view?.choices?.setup_step ?? (setup === "done" ? "on" : "memory"));
  const usable = $derived(!!view?.available && (view.agents.length > 0 || view.choices !== null));

  let problem = $state<string | null>(null);
  let saving = $state(false);
  /** One save at a time, so that an older choice never lands last. */
  let saves: Promise<unknown> = Promise.resolve();
  function save(change: Partial<MemoryChoices>, key?: SearchKey): Promise<void> {
    const saved = saves.then(async () => {
      const sent = edits;
      const next = await saveMemory(memory.data, { ...sent, ...change }, key);
      // A read that started before the save must not bring the old step back.
      await client.cancelQueries({ queryKey: queries.memory().queryKey });
      client.setQueryData(queries.memory().queryKey, { body: next, epoch: null, revision: null, decodedBytes: 0 });
      if (edits === sent) edits = {};
    });
    saves = saved.catch(() => {});
    return saved;
  }
  async function press(change: Partial<MemoryChoices>): Promise<void> {
    saving = true; problem = null;
    try { await save(change); } catch (error) { problem = saveFailureText(error, "Could not save."); } finally { saving = false; }
  }
  function edit(change: typeof edits): void {
    edits = { ...edits, ...change };
    problem = null;
    void save({}).catch(error => { problem = saveFailureText(error, "Could not save."); });
  }

  let begun = false;
  let turnedOnHere = $state(false);
  $effect(() => {
    if (setup === null || !usable) return;
    untrack(() => {
      // An open setup counts as started, so that the page and the card say how to go on.
      if (setup === "new" && !begun) { begun = true; void press({ setup_step: "memory" }); }
      if (setup !== "done") turnedOnHere = true;
      else if (!turnedOnHere) replaceAddress(settingsHref("self-improving"));
    });
  });

  /** From the last step a person changes one thing, and comes back. */
  let changing = false;
  async function next(): Promise<void> {
    await press(nextStep());
    if (problem === null) changing = false;
  }
  const nextStep = () => ({ setup_step: changing ? "on" : SETUP_STEPS[SETUP_STEPS.indexOf(step) + 1]! }) as const;
  function change(to: SetupStep): void { changing = true; void press({ setup_step: to }); }
  const turnOn = () => void press({ enabled: true, setup_step: "on" });

  let service = $state<SearchServiceId>("voyage");
  let key = $state("");
  let keyProblem = $state<string | null>(null);
  $effect(() => { void key; void service; keyProblem = null; });
  async function saveKey(): Promise<void> {
    if (saving) return;
    if (!key.trim()) return next();
    saving = true; keyProblem = null;
    try { await save(nextStep(), { service, key: key.trim() }); changing = false; key = ""; }
    catch (error) { keyProblem = searchKeyFailure(error); }
    finally { saving = false; }
  }

  const signedOut = $derived(view ? signedOutAgents(view) : []);
  const modelId = (use: ModelUse) => view ? modelIdOf(view.agents, chosenModel(view, use), use) : null;
  const complete = $derived(modelId("notes") !== null && modelId("memory") !== null);
  /** The agents of the two models stand in the choices from here on. A later new agent does not change them. */
  const keepModels = () => { edits = { ...edits, notes_model: chosenModel(view!, "notes"), memory_model: chosenModel(view!, "memory") }; void next(); };
  function modelName(use: ModelUse): string {
    const agent = view?.agents.find(({ backend_key }) => backend_key === chosenModel(view, use)?.backend_key);
    return modelDisplayName(agent?.models.map(model => ({ ...model })) ?? [], modelId(use)) ?? "No model";
  }
</script>

{#snippet failure()}{#if problem}<p class="office-problem" role="alert">{problem}</p>{/if}{/snippet}

{#if view === undefined || !usable}
  <SettingsRead error={memory.error} hasData={view !== undefined} onRetry={() => memory.refetch()} loadingText="Loading…">
    <p class="settings-none">This installation cannot set this up now. <a href={settingsHref("self-improving")}>Self-improving staff</a></p>
  </SettingsRead>
{:else if setup !== "done" || turnedOnHere}
  <MemoryRoom scene={step === "on" ? "off" : step} lit={setup === "done"} crowded={step === "accounts" || step === "search"}>
    {#if setup === "done"}
      <OfficeStep name="learning" title="Your staff is learning." lead="Work as usual. It learns from each task that you finish.">
        {#snippet buttons()}<Button variant="primary" href="#/review">Go to Review</Button>{/snippet}
      </OfficeStep>
    {:else if step === "memory"}
      <OfficeStep name="memory" title="Give your staff a memory." lead="Your staff remembers what you like and what you do not like, so you do not have to say it twice.">
        {#snippet buttons()}<Button variant="primary" disabled={saving} onclick={() => void next()}>Set up</Button>{@render failure()}{/snippet}
      </OfficeStep>
    {:else if step === "learn"}
      <OfficeStep name="learn" title="Choose what it learns." lead="You can change it later." wide>
        <LearnCards onlyTaste={view.choices?.only_my_taste ?? false} onchange={only_my_taste => edit({ only_my_taste })} onenter={() => void next()} />
        {#snippet buttons()}<Button variant="primary" disabled={saving} onclick={() => void next()}>Continue</Button>{@render failure()}{/snippet}
      </OfficeStep>
    {:else if step === "models"}
      <OfficeStep name="models" title="Choose two models." lead="One takes notes, and one keeps the memory. They run in the background on your own agents, and use their tokens." wide>
        <div class="memory-card">
          <MemoryModelRow use="notes" {view} onchoose={notes_model => edit({ notes_model })} />
          <MemoryModelRow use="memory" {view} onchoose={memory_model => edit({ memory_model })} />
        </div>
        {#each signedOut as agent (agent.backend_key)}
          <p class="office-problem signed-out" role="alert">{agent.label} is not signed in on the home machine. <button type="button" class="office-link" onclick={() => askForSignIn({ backendKey: agent.backend_key, machineId: null })}>Sign in</button></p>
        {/each}
        {#snippet buttons()}<Button variant="primary" disabled={saving || signedOut.length > 0 || !complete} onclick={keepModels}>Continue</Button>{@render failure()}{/snippet}
      </OfficeStep>
    {:else if step === "accounts"}
      <OfficeStep name="accounts" title="Learn from your accounts." lead={WHAT_IT_LEARNS} wide>
        <MemorySources setup />
        {#snippet buttons()}<Button variant={accounts ? "primary" : "secondary"} disabled={saving} onclick={() => void next()}>{accounts ? "Continue" : "Skip"}</Button>{@render failure()}{/snippet}
      </OfficeStep>
    {:else if step === "search"}
      <OfficeStep name="search" title="Help your staff find things." lead="Your staff searches its memory by exact words. With a key from one of these services, it also finds things that mean the same. Voyage also receives saved pictures and pictures used for visual search. The service can charge for both." wide>
        <SearchKeySteps bind:id={service} bind:key problem={keyProblem} onenter={() => void saveKey()} />
        {#snippet buttons()}<Button variant={key.trim() ? "primary" : "secondary"} disabled={saving} onclick={() => void saveKey()}>{key.trim() ? (saving ? "Checking" : "Continue") : "Skip"}</Button>{@render failure()}{/snippet}
      </OfficeStep>
    {:else if setup === "failed"}
      <OfficeStep name="failed" title="It did not turn on." lead={view.problem?.setup_text}>
        {#snippet buttons()}<Button variant="primary" disabled={saving} onclick={turnOn}>Try again</Button><Button disabled={saving} onclick={() => change("models")}>Choose other models</Button>{@render failure()}{/snippet}
      </OfficeStep>
    {:else}
      {@const starting = saving || setup === "starting"}
      {@const download = downloadWords(view)}
      {@const downloads = view.programs_download?.downloaded_bytes != null}
      <OfficeStep name="on" title="Turn it on." lead={`Nothing is read before this.${download && !downloads ? ` ${download}` : ""}`} wide>
        <div class="memory-card">
          {#each [
            ["Learns", view.choices?.only_my_taste ? "Only your taste" : "Your taste and your work", "learn"],
            ["Models", `${modelName("notes")} and ${modelName("memory")}`, "models"],
            ["Accounts", accounts ?? "None", "accounts"],
            ["Search", view.search_service ? `By meaning, with ${searchService(view.search_service).name}` : "By exact words", "search"],
          ] as const as [label, description, to] (to)}
            <SettingsRow {label} {description}>{#snippet control()}<Button variant="ghost" disabled={starting} aria-label={`Change ${label}`} onclick={() => change(to)}>Change</Button>{/snippet}</SettingsRow>
          {/each}
        </div>
        {#snippet buttons()}<Button variant="primary" disabled={starting} onclick={turnOn}>{#if setup === "starting"}<span class="spin" aria-hidden="true"></span>{downloads ? download : "Turning on"}{:else}Turn on{/if}</Button>{@render failure()}{/snippet}
      </OfficeStep>
    {/if}
  </MemoryRoom>
{/if}

<style>
  .signed-out { margin-top: var(--space-3) !important; }
  .signed-out .office-link { padding: 0; font-size: inherit; color: inherit; }
  .spin { width: 13px; height: 13px; border: 2px solid currentColor; border-right-color: transparent; border-radius: 50%; animation: regular-staff-spin var(--motion-loop-spin) linear infinite; }
</style>

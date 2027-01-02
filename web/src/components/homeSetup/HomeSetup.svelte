<script lang="ts">
  import { visit } from "../../lib/pageMove/visit";
  /** The setup that a new home opens in. docs/home-setup.md says how a home knows that it is new. */
  import { onDestroy, onMount, untrack } from "svelte";
  import { useQueryClient } from "@tanstack/svelte-query";
  import { createQuery } from "../../lib/createQuery";
  import type { HomeSetup, HomeSetupStep } from "../../../../server/home_setup/contracts";
  import { desktopBridge } from "../../desktop/bridge";
  import { bossLooksDifferent, clearDraft } from "../../lib/avatars/avatars.svelte";
  import { homeAgents } from "../../lib/homeSetup/agentWatch.svelte";
  import { setupJustFinished } from "../../lib/homeSetup/justFinished.svelte";
  import { mutateJson } from "../../lib/mutate";
  import type { WaitingReadNotice } from "../../../../server/connections/found_contracts";
  import { ConnectionChoice, foundNames, readFoundConnections } from "../../lib/connections/found.svelte";
  import { readSkills, skillChoices, type SkillChoice } from "../../lib/personalSkills.svelte";
  import { queries } from "../../lib/queryCatalogue";
  import FeltAvatar from "../avatars/FeltAvatar.svelte";
  import HelloStep from "../office/HelloStep.svelte";
  import { helloLight } from "../office/helloLight.svelte";
  import OfficeStep from "../office/OfficeStep.svelte";
  import Office from "../office/Office.svelte";
  import AgentDidNotInstall from "./AgentDidNotInstall.svelte";
  import AgentStatus from "./AgentStatus.svelte";
  import BringAlong from "./BringAlong.svelte";
  import RowSkeletons from "../connections/RowSkeletons.svelte";
  import ChooseAgents from "./ChooseAgents.svelte";
  import ChooseLook from "./ChooseLook.svelte";
  import ChooseModel from "./ChooseModel.svelte";
  import ChoosePackages from "./ChoosePackages.svelte";
  import ConnectGitHub from "./ConnectGitHub.svelte";
  import GiveFirstTask from "./GiveFirstTask.svelte";

  let { unfinishedStep, joinedMachine, onjoined }: {
    /** Null: the home is in use, and only shows the agents of a machine that joined it. */
    unfinishedStep: HomeSetupStep | null;
    joinedMachine: string | null;
    onjoined: () => void;
  } = $props();

  const BOSS = { kind: "chief" } as const;
  const client = useQueryClient();
  const bridge = desktopBridge();
  // The Mac app says hello on its own setup page, before there is a home.
  const saysHello = untrack(() => !bridge && !joinedMachine && unfinishedStep === "agents");
  let step = $state<"hello" | HomeSetupStep>(saysHello ? "hello" : untrack(() => joinedMachine ? null : unfinishedStep) ?? "agents");
  const light = helloLight(() => saysHello);
  // The drawn Boss sits there until his look is another one.
  const avatars = createQuery(() => queries.avatars());
  const picked = $derived(bossLooksDifferent(avatars.data));
  homeAgents.inSetup = true;
  onDestroy(() => { homeAgents.inSetup = false; clearDraft(BOSS); });

  /** What the person picked for The Boss, also when they go back. */
  let agentPick = $state<string | null>(null);
  let modelPick = $state<string | null>(null);

  let why: AgentDidNotInstall;

  let home = $state<"this-mac" | "server" | null>(null);
  onMount(async () => {
    if (step === "bring") {
      await scanSkills();
      if (!choices.length && !connectionChoices.length) step = "task";
    }
    const address = await bridge?.storedServerAddress?.();
    if (address) home = ["127.0.0.1", "localhost", "[::1]"].includes(new URL(address).hostname) ? "this-mac" : "server";
  });

  const keep = (setup: HomeSetup) => client.setQueryData(queries.homeSetup().queryKey, setup);
  async function save(next: HomeSetupStep): Promise<void> {
    keep(await mutateJson<HomeSetup>("/api/home-setup/step", { method: "PUT", body: { step: next } }));
  }

  async function agentsChosen(): Promise<void> {
    if (joinedMachine) {
      if (unfinishedStep) { step = unfinishedStep; onjoined(); }
      else await offerSkills();
      return;
    }
    // The app shows its question only right after a press, so this comes before the save.
    const asked = bridge?.offerThisMac?.().catch(() => false);
    await save("model");
    if (await asked) return;
    step = "model";
  }
  async function modelChosen(backendKey: string, model: string, accountId: string): Promise<void> {
    await mutateJson("/api/home-setup/agent", { method: "PUT", body: { backend_key: backendKey, account_id: accountId, model } });
    await save("look");
    step = "look";
  }
  // A query keeps only what something reads now, and the steps read this one later.
  const packages = createQuery(() => ({ ...queries.packages(), notifyOnChangeProps: "all" as const }));
  const hasCoding = $derived(!!packages.data?.packages.find(item => item.id === "coding")?.added_manager_id);
  const hasPackage = $derived(!!packages.data?.packages.some(item => item.added_manager_id));
  async function goTo(next: HomeSetupStep): Promise<void> { await save(next); step = next; }
  let packagePicks = $state<string[]>([]);
  async function packagesChosen(ids: string[]): Promise<void> {
    const failure = ids.length === 0 ? null
      : await mutateJson("/api/home-setup/packages", { method: "POST", body: { package_ids: ids } }).then(() => null, (cause: unknown) => ({ cause }));
    // The home can add a package although its answer got lost. A failed read throws nothing here.
    const { data } = await packages.refetch();
    const here = (id: string) => !!data?.packages.find(item => item.id === id)?.added_manager_id;
    if (failure && !ids.every(here)) throw failure.cause;
    if (ids.includes("coding") || here("coding") || hasCoding) await goTo("github");
    else await offerSkills();
  }

  // Keep the choices until the person leaves setup. Back must keep the version they read.
  let choices = $state.raw<SkillChoice[]>([]);
  let connectionChoices = $state.raw<ConnectionChoice[]>([]);
  let away = $state<string[]>([]);
  let waitingReads = $state.raw<readonly WaitingReadNotice[]>([]);
  let unreadable = $state<{ program: string; computer: string }[]>([]);
  let brought = $state(false);
  const beforeSkills = $derived<HomeSetupStep>(joinedMachine ? "agents" : hasCoding ? "github" : "packages");

  async function afterSkills() {
    if (joinedMachine) onjoined();
    else await goTo("task");
  }
  async function scanSkills() {
    // A computer that cannot answer must not block setup. Settings can look again.
    const [skillScan, connScan] = await Promise.all([
      readSkills(joinedMachine).catch(() => null),
      readFoundConnections(joinedMachine, { setup: true }).catch(() => null),
    ]);
    if (skillScan) choices = skillChoices(skillScan);
    if (connScan) {
      unreadable = [...connScan.unreadable];
      waitingReads = connScan.waiting;
      const nameOf = foundNames(connScan.items);
      const found = connScan.items.map(item => new ConnectionChoice(item, nameOf(item))).filter(choice => choice.selectable || choice.item.connected);
      connectionChoices = found.some(choice => !choice.item.connected) ? found : [];
    }
    away = [...new Set([...(skillScan?.away ?? []), ...(connScan?.away ?? [])])];
  }
  async function offerSkills() {
    if (!choices.length && !connectionChoices.length) await scanSkills();
    if (!choices.length && !connectionChoices.length) await afterSkills();
    else if (joinedMachine) step = "bring";
    else await goTo("bring");
  }
  async function finish(task: string): Promise<void> {
    const setup = await mutateJson<HomeSetup>("/api/home-setup/finish", { method: "POST", body: task ? { first_task: task } : {} });
    setupJustFinished.here = true;
    visit("#/workspace/chief-of-staff");
    void client.invalidateQueries({ queryKey: queries.firstTask().queryKey });
    keep(setup);
  }

  /** Another device can finish the setup while this page stays open. */
  function readAgain(): void {
    if (document.visibilityState === "visible") void client.refetchQueries({ queryKey: queries.homeSetup().queryKey });
  }
</script>

<svelte:window onfocus={readAgain} />
<svelte:document onvisibilitychange={readAgain} />

{#snippet status()}{#if step !== "hello" && step !== "agents"}<AgentStatus onwhy={agent => why.open(agent)} />{/if}{/snippet}
{#snippet boss(size: number)}<FeltAvatar owner={BOSS} {size} role="hero" changeMode="draft" />{/snippet}

<Office page={() => document.querySelector(".board-workspace-right")} lightDown={!light.up} chair={boss} {picked} {status}>
  {#if step === "hello"}
    <HelloStep lit={light.up} onnext={() => { step = "agents"; }} />
  {:else if step === "agents"}
    {#key joinedMachine}
      <ChooseAgents machineId={joinedMachine} {home} onback={saysHello ? () => { step = "hello"; } : undefined} onchosen={agentsChosen} />
    {/key}
  {:else if step === "model"}
    <ChooseModel bind:agentPick bind:modelPick onback={() => { step = "agents"; }} onchosen={modelChosen} />
  {:else if step === "look"}
    <ChooseLook onback={() => { step = "model"; }} onchosen={() => goTo("packages")} />
  {:else if step === "packages"}
    <ChoosePackages bind:chosen={packagePicks} onback={() => { step = "look"; }} ondone={packagesChosen} />
  {:else if step === "github"}
    <ConnectGitHub onback={() => { step = "packages"; }} ondone={offerSkills} />
  {:else if step === "bring"}
    {#if choices.length || connectionChoices.length}
      <BringAlong {choices} {connectionChoices} {away} {unreadable} {waitingReads} bind:brought onback={() => { step = beforeSkills; }} ondone={afterSkills} />
    {:else}
      <OfficeStep name="bring" title="Looking on your computers." wide>
        <RowSkeletons rows={4} icon label="Looking on your computers…" />
      </OfficeStep>
    {/if}
  {:else}
    <GiveFirstTask {hasPackage} onback={() => { step = choices.length || connectionChoices.length ? "bring" : beforeSkills; }} ondone={finish} />
  {/if}
</Office>
<AgentDidNotInstall bind:this={why} onother={() => { step = "agents"; }} />

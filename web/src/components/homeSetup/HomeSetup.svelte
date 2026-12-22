<script lang="ts">
  /** The setup that a new home opens in. docs/home-setup.md says how a home knows that it is new. */
  import { onDestroy, onMount, untrack } from "svelte";
  import { createQuery, useQueryClient } from "@tanstack/svelte-query";
  import type { HomeSetup, HomeSetupStep } from "../../../../server/home_setup/contracts";
  import { desktopBridge } from "../../desktop/bridge";
  import { clearDraft, sameAvatar, savedEntry, shownAvatar } from "../../lib/avatars/avatars.svelte";
  import { mutateJson } from "../../lib/mutate";
  import { queries } from "../../lib/queryCatalogue";
  import FeltAvatar from "../avatars/FeltAvatar.svelte";
  import HelloStep from "../office/HelloStep.svelte";
  import { helloLight } from "../office/helloLight.svelte";
  import Office from "../office/Office.svelte";
  import ChooseAgents from "./ChooseAgents.svelte";
  import ChooseLook from "./ChooseLook.svelte";
  import ChooseModel from "./ChooseModel.svelte";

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
  const saved = $derived(savedEntry(avatars.data, BOSS));
  const look = $derived(shownAvatar(avatars.data, BOSS));
  const picked = $derived(!!saved && !!look && !(sameAvatar(look.avatar, saved.avatar_default) && look.colour === saved.colour_default));
  onDestroy(() => clearDraft(BOSS));

  /** What the person picked for The Boss, also when they go back. */
  let agentPick = $state<string | null>(null);
  let modelPick = $state<string | null>(null);

  let home = $state<"this-mac" | "server" | null>(null);
  onMount(async () => {
    const address = await bridge?.storedServerAddress?.();
    if (address) home = ["127.0.0.1", "localhost", "[::1]"].includes(new URL(address).hostname) ? "this-mac" : "server";
  });

  const keep = (setup: HomeSetup) => client.setQueryData(queries.homeSetup().queryKey, setup);
  async function save(next: HomeSetupStep): Promise<void> {
    keep(await mutateJson<HomeSetup>("/api/home-setup/step", { method: "PUT", body: { step: next } }));
  }

  async function agentsChosen(): Promise<void> {
    if (joinedMachine) {
      if (unfinishedStep) step = unfinishedStep;
      onjoined();
      return;
    }
    // The app shows its question only right after a press, so this comes before the save.
    const asked = bridge?.offerThisMac?.().catch(() => false);
    await save("model");
    if (await asked) return;
    step = "model";
  }
  async function modelChosen(backendKey: string, model: string): Promise<void> {
    await mutateJson("/api/home-setup/agent", { method: "PUT", body: { backend_key: backendKey, model } });
    await save("look");
    step = "look";
  }
  async function finish(): Promise<void> {
    const setup = await mutateJson<HomeSetup>("/api/home-setup/finish", { method: "POST", body: {} });
    window.location.hash = "#/workspace/chief-of-staff";
    keep(setup);
  }

  /** Another device can finish the setup while this page stays open. */
  function readAgain(): void {
    if (document.visibilityState === "visible") void client.refetchQueries({ queryKey: queries.homeSetup().queryKey });
  }
</script>

<svelte:window onfocus={readAgain} />
<svelte:document onvisibilitychange={readAgain} />

{#snippet boss(size: number)}<FeltAvatar owner={BOSS} {size} role="hero" changeMode="draft" />{/snippet}

<Office page={() => document.querySelector(".board-workspace-right")} lightDown={!light.up} chair={boss} {picked}>
  {#if step === "hello"}
    <HelloStep lit={light.up} onnext={() => { step = "agents"; }} />
  {:else if step === "agents"}
    {#key joinedMachine}
      <ChooseAgents machineId={joinedMachine} {home} onback={saysHello ? () => { step = "hello"; } : undefined} onchosen={agentsChosen} />
    {/key}
  {:else if step === "model"}
    <ChooseModel bind:agentPick bind:modelPick onback={() => { step = "agents"; }} onchosen={modelChosen} />
  {:else}
    <ChooseLook onback={() => { step = "model"; }} onchosen={finish} />
  {/if}
</Office>

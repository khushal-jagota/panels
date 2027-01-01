<script lang="ts">
  import { CHIEF_LABEL } from "../../../server/shared/identity.ts";
  import { messageDraftKey } from "../lib/conversation/composerDraft";
  import { postOwnerSend } from "../lib/conversation/ownerSend";
  import { onDestroy, setContext, untrack } from "svelte";
  import { navigationApplication } from "../lib/navigation/application.svelte";

  import { createQuery } from "../lib/createQuery";
  import HolderDocument from './pageKit/HolderDocument.svelte';
  import {holderPageQuery} from '../lib/pageKit/holderEditing';
  import HolderPageHeader from "./pageHeader/HolderPageHeader.svelte";
  import { BUTTON_HOLDER, type ButtonHolder } from "../lib/actionButtons/holder";
  import ManagerFrame from "./ManagerFrame.svelte";
  import type { ConversationState } from "../lib/conversation/conversationState";
  import { keepsPage } from "../lib/keptPage.svelte";
  import { returningConversationState } from "../lib/pageSwipe/pagePlace.svelte";
  import ButtonsAboveTickets from "./actionButtons/ButtonsAboveTickets.svelte";
  import PageTickets from "./pageKit/PageTickets.svelte";
  import BossFirstWords from "./homeSetup/BossFirstWords.svelte";
  import { setupJustFinished } from "../lib/homeSetup/justFinished.svelte";
  import LiveConversation from "./conversation/LiveConversation.svelte";
  import { mutateJson } from "../lib/mutate";
  import { queries } from "../lib/queryCatalogue";
  import {
    type BackendSnapshot,
    type DeliveredMessage,
    type OwnerSendBody
  } from "../lib/conversation/wire";

  import type { ViewerTarget } from "../lib/filePreview";
  let { requestedConversationId = null, openedFile = null, onOpenFile }: { requestedConversationId?: string | null; openedFile?: ViewerTarget | null; onOpenFile: (file: ViewerTarget | null, moves: boolean) => void } = $props();
  const navigation = (() => {
    const value = navigationApplication();
    if (!value) throw new Error("Chief conversation requires the application navigation owner");
    return value;
  })();

  keepsPage("chief");
  let root = $state<HTMLElement | null>(null);
  let displayed = $state.raw<import("../lib/navigation/knowledge").EffectiveNavigationView | null>(null);
  $effect(() => { const view = navigation.selectors.effective; if (view) displayed = view; });
  let chief = $derived(displayed ? navigation.presentationFor(displayed).chief : null);
  $effect(()=>navigation.owner.setDemand('chief',{selected:{kind:'chief',id:'chief'},selected_conversation_id:selectedPastConversationId,windows:[]}));
  onDestroy(()=>navigation.owner.setDemand('chief',undefined));
  let conversationState = $state<ConversationState>(returningConversationState() ?? "rest");
  setContext<ButtonHolder>(BUTTON_HOLDER, { path: "/api/managers/chief", pressable: true, openChat: () => { conversationState = "opened"; } });
  let conversationId = $state<string | null>(null);
  let selectedPastConversationId = $state<string | null>(null);
  let shownConversationId = $derived(selectedPastConversationId ?? conversationId);
  let requestedConversationApplied: string | null | undefined;
  $effect(() => {
    if (!chief || requestedConversationApplied === requestedConversationId) return;
    requestedConversationApplied = requestedConversationId;
    selectedPastConversationId = requestedConversationId && requestedConversationId !== chief.conversation_id ? requestedConversationId : null;
    if (requestedConversationId) conversationState = "opened";
  });
  let observedPointer: string | undefined = $state();
  const backendCards = createQuery(() => queries.backends());
  let backends = $state<readonly BackendSnapshot[]>(untrack(() => backendCards.data ?? []));
  const startValues = createQuery(() => queries.chiefConversationStartValues());
  const chiefPage=createQuery(()=>holderPageQuery({kind:'chief',id:'chief'}));
  const chiefSettings = createQuery(() => queries.chiefSettings());
  const firstTask = createQuery(() => queries.firstTask());
  const first = $derived(firstTask.data?.first_task ?? null);
  // After the setup, the page opens on what The Boss says.
  const hasFirst = $derived(first !== null);
  $effect(() => {
    if (!hasFirst && !setupJustFinished.here) return;
    setupJustFinished.here = false;
    conversationState = "opened";
  });

  $effect(() => {
    if (!chief) return;
    const pointer = JSON.stringify(chief.conversation_id);
    if (pointer !== observedPointer) {
      observedPointer = pointer;
      conversationId = chief.conversation_id;
    }
  });

  async function sendToTheChief(body: OwnerSendBody): Promise<DeliveredMessage> {
    return postOwnerSend("/api/managers/chief/conversation/send", body);
  }
  async function newConversation():Promise<void> {
    await mutateJson("/api/managers/chief/conversation/reset",{method:"POST"});
    conversationId=null;
  }

  $effect(() => { if (backendCards.data) backends = backendCards.data; });
</script>

<div class="chief-workspace-host" bind:this={root}>
<ManagerFrame class="chief-workspace" owner={{ kind: "chief", id: "chief" }} bind:conversationState {openedFile} {onOpenFile}>
  <HolderPageHeader owner={{kind:"chief"}} name={CHIEF_LABEL}
    machineId={chiefSettings.data?.machine_id}
    recap={chiefSettings.data && {text: chiefSettings.data.recap, updatedAt: chiefSettings.data.recap_updated_at, requestedAt: chiefSettings.data.recap_requested_at}}>
    {#snippet title()}{CHIEF_LABEL}{/snippet}
  </HolderPageHeader>
  <ButtonsAboveTickets document={chiefPage.data?.page} />
  <section class="manager-workers" aria-label="Tasks">
    <PageTickets principal={{ kind: "chief", id: "chief" }} />
  </section>
  {#if chiefPage.data?.page}<div class="manager-content"><HolderDocument holder={{kind:"chief",id:"chief"}}/></div>{/if}
  {#snippet conversation()}
  {#snippet firstWords()}{#if first}<BossFirstWords task={first} />{/if}{/snippet}
  <LiveConversation
    ownerLoading={!chief}
    bind:conversationState
    conversationId={shownConversationId}
    bind:selectedPastConversationId
    readOnly={selectedPastConversationId !== null}
    persistenceKey={messageDraftKey({ kind: "chief", id: "chief" })}
    uploadOwner={{kind:"chief",id:"chief"}}
    label={CHIEF_LABEL}
    bind:backends
    startValues={startValues.data ?? null}
    senderLabel="owner"
    sendMessage={sendToTheChief}
    onNewConversation={newConversation}
    onSaveAccount={(choice) => mutateJson("/api/managers/chief/launch-defaults", { method: "PUT", body: choice })}
    emptyState={first ? firstWords : undefined}
  />

  {/snippet}
</ManagerFrame>
</div>
<style>
  .chief-workspace-host { display:contents; }
  .manager-workers, .manager-content { margin-top:var(--page-section-gap); }
</style>

<script lang="ts">
  import { BUTTON_HOLDER, type ButtonHolder } from "../lib/actionButtons/holder";
  import { standsAboveTickets } from "../lib/actionButtons/place";
  import { linkLabels } from "../lib/markdownLinks";
  import { messageDraftKey } from "../lib/conversation/composerDraft";
  import { postOwnerSend } from "../lib/conversation/ownerSend";
  import { createQuery } from "@tanstack/svelte-query";
  import { onMount, onDestroy, setContext, untrack } from "svelte";
  import { readPage } from "../lib/pageReads";
  import { createPageBody } from "../lib/pageBody.svelte";
  import PageBodyPlaceholder from "./PageBodyPlaceholder.svelte";
  import { mutateJson } from "../lib/mutate";
  import { queries } from "../lib/queryCatalogue";
  import ButtonsAboveTickets from "./actionButtons/ButtonsAboveTickets.svelte";
  import PageTickets from "./pageKit/PageTickets.svelte";
  import HolderDocument from "./pageKit/HolderDocument.svelte";
  import {holderPageQuery} from "../lib/pageKit/holderEditing";
  import { navigationApplication } from "../lib/navigation/application.svelte";
  import type { EffectiveNavigationView } from "../lib/navigation/knowledge";


  import type { ConversationState } from "../lib/conversation/conversationState";
  import { returningConversationState } from "../lib/pageSwipe/pagePlace.svelte";
  import {
    type BackendSnapshot,
    type DeliveredMessage,
    type OwnerSendBody
  } from "../lib/conversation/wire";
  import { opensInPlace } from "../lib/workspaceRailInteraction";
  import { restoreManager } from "../lib/managers/restore";
  import { archivedDay } from "../lib/settings/statusText";
  import Button from "./Button.svelte";
  import CloudProblemLine from "./cloud/CloudProblemLine.svelte";
  import ErrorLine from "./ErrorLine.svelte";
  import MarkdownBlock from "./MarkdownBlock.svelte";
  import LiveConversation from "./conversation/LiveConversation.svelte";
  import ResourceState from "./ResourceState.svelte";
  import HolderPageHeader from "./pageHeader/HolderPageHeader.svelte";
  import ManagerFrame from "./ManagerFrame.svelte";
  import ArtifactsBand from "./ArtifactsBand.svelte";
  import PackageDraft from "./packages/PackageDraft.svelte";
  import PageCardRow from "./pageKit/PageCardRow.svelte";
  import type { ManagerWorkspaceContent } from "../lib/types";
  import { workspaceAddress, type ManagerPage } from "../lib/workspaceAddress";
  import { managerConversationKey } from "../lib/conversation/managerPersistence";

  export type ManagerWorkspaceResource = {
    data: ManagerWorkspaceContent | undefined;
    error: unknown;
    isLoading: boolean;
  };

  let {
    itemId,
    requestedConversationId = null,
    page,
    workspaceResource = null
  }: {
    itemId: string;
    requestedConversationId?: string | null;
    page?: ManagerPage;
    workspaceResource?: ManagerWorkspaceResource | null;
  } = $props();

  const holderPage=createQuery(()=>holderPageQuery({kind:'manager',id:itemId}));
  const ownWorkspace = createQuery(() => ({
    ...queries.managerWorkspaceContent(itemId),
    enabled: workspaceResource === null
  }));
  const navigation=(()=>{
    const context=navigationApplication();
    if(!context) throw new Error('ManagerWorkspace requires the application navigation owner');
    return context;
  })();

  let displayedView=$state.raw<EffectiveNavigationView | undefined>(undefined);
  $effect(()=>{const view=navigation.selectors.effective;if(view) displayedView=view;});
  let shared=$derived(displayedView ? navigation.presentationFor(displayedView) : undefined);
  let publicItem=$derived(shared?.managersById.get(itemId));
  let archivedAt=$derived(publicItem?.archived_at ?? null);
  setContext<ButtonHolder>(BUTTON_HOLDER, {
    get path() { return `/api/managers/${encodeURIComponent(itemId)}`; },
    get pressable() { return archivedAt === null; },
    openChat: () => { conversationState = "opened"; }
  });
  let restoring=$state(false);
  let restoreError=$state<unknown>(null);
  async function restore(): Promise<void> {
    restoring=true; restoreError=null;
    try { await restoreManager(itemId); }
    catch(error) { restoreError=error; }
    finally { restoring=false; }
  }
  let content=$derived(workspaceResource ?? ownWorkspace);
  let workspace=$derived({data:publicItem && content.data ? {...publicItem,...content.data} : undefined,
    error:content.error,isLoading:content.isLoading || !publicItem});
  let headerElement=$state<HTMLElement | null>(null);
  const body = createPageBody(readPage({ openManagerId: untrack(() => itemId), markedTicketId: null, chiefMarked: false }, navigation), () => workspace.data !== undefined);
  const bodyComesLate = body.comesLate;
  let whole = $derived(body.whole);

  const startValues = createQuery(() => queries.managerConversationStartValues(itemId));
  let conversationId = $state<string | null>(null);
  let selectedPastConversationId = $state<string | null>(null);
  let selectedConversationId = $derived(selectedPastConversationId ?? conversationId);
  let historyOwner=$derived({kind:'manager' as const,id:itemId});
  $effect(()=>navigation.owner.setDemand('manager',{selected:historyOwner,selected_conversation_id:selectedPastConversationId,windows:[]}));
  onDestroy(()=>navigation.owner.setDemand('manager',undefined));
  let conversationState = $state<ConversationState>(returningConversationState() ?? "rest");
  // The address says what stands on the page, and the person can still open or close the conversation.
  $effect(() => {
    if (page) conversationState = page === "conversation" ? "opened" : "rest";
  });
  /** A link in the chat to the page that is under it does not change the address. */
  function showPageBehind(event: MouseEvent): void {
    const link = (event.target as Element).closest<HTMLAnchorElement>("a[href]");
    if (page === "package" && link?.hash === window.location.hash && opensInPlace(event)) conversationState = "rest";
  }
  let requestedConversationApplied: string | null | undefined;
  $effect(() => {
    if (!workspace.data || requestedConversationApplied === requestedConversationId) return;
    requestedConversationApplied = requestedConversationId;
    selectedPastConversationId = requestedConversationId && requestedConversationId !== workspace.data.conversation_id ? requestedConversationId : null;
    if (requestedConversationId) conversationState = "opened";
  });
  const backendCards = createQuery(() => queries.backends());
  let backends = $state<readonly BackendSnapshot[]>(untrack(() => backendCards.data ?? []));

  let observedPointer=$state<string | null>(null);
  $effect(() => {
    const item=publicItem;
    if(!item) return;
    const identity=JSON.stringify([itemId,item.conversation_id]);
    if(identity!==observedPointer) {
      observedPointer=identity;
      conversationId=item.conversation_id;
    }
  });

  $effect(() => { if (backendCards.data) backends = backendCards.data; });

  async function sendMessage(body: OwnerSendBody): Promise<DeliveredMessage> {
    return postOwnerSend(`/api/managers/${encodeURIComponent(itemId)}/conversation/send`, body);
  }

  async function newConversation(): Promise<boolean> {
    const result = await mutateJson<{conversation_id: string | null}>(
      `/api/managers/${encodeURIComponent(itemId)}/conversation/reset`, {method:"POST"});
    conversationId = result.conversation_id;
    return result.conversation_id !== null;
  }

</script>

{#snippet archivedNotice()}
  <span class="manager-archived">Archived {archivedDay(archivedAt ?? 0)}. Restore it to send a message.
    <Button disabled={restoring} onclick={() => void restore()}>Restore</Button></span>
  {#if restoreError}<ErrorLine error={restoreError} />{/if}
{/snippet}
<ManagerFrame
  owner={{ kind: "manager", id: itemId }}
  class="manager-resource-workspace"
  bind:conversationState
  data-manager-workspace={itemId}
  data-manager-view={itemId}
  data-page-body-waiting={body.waiting}
>
    <ResourceState shape="document"
      error={workspace.error}
      loading={!publicItem}
      hasData={publicItem !== undefined}
      loadingText="Loading manager…"
    >
      {#if publicItem}
          {@const head = publicItem}
          {#if page === "package"}
            <PackageDraft managerId={itemId} place={[head.project ?? "No project", { label: head.title, href: workspaceAddress({ kind: "manager", id: itemId, page: "conversation" }) }]} />
          {:else}
          <div bind:this={headerElement}>
          <HolderPageHeader owner={{kind:"manager",id:head.id}} name={head.title} place={head.project ?? "No project"} stateFact={archivedAt !== null ? "Archived" : head.settled ? "Settled" : null}
            machineId={whole ? workspace.data?.machine_id : undefined} settled={head.settled ?? false} archived={archivedAt !== null} recapArrives={bodyComesLate}
            recap={whole && workspace.data ? {text:workspace.data.recap, updatedAt:workspace.data.recap_updated_at, requestedAt:workspace.data.recap_requested_at} : undefined}>
            {#snippet title()}{linkLabels(head.title)}{/snippet}
          </HolderPageHeader>
          </div>
          {/if}
      {/if}
      {#if body.placeholder && page !== "package"}<PageBodyPlaceholder loadingText="Loading manager…" />{/if}
      {#if whole && workspace.data && page !== "package"}
        {@const item = workspace.data}
          <div class:page-arrives={bodyComesLate}>
          <CloudProblemLine cloud={item.cloud} owner={{kind:"manager",id:itemId}} machineId={item.machine_id} conversationId={conversationId} agent={startValues.data?.backend_key ?? ""} />

          {#snippet tickets()}
            <section class="manager-workers" aria-label="Tasks">
              <PageTickets principal={{ kind: "manager", id: itemId }} />
            </section>
          {/snippet}
          <ButtonsAboveTickets document={holderPage.data?.page} />
          {@render tickets()}
          {#if holderPage.data?.page?.blocks.some((block) => !standsAboveTickets(block))}<div class="manager-content"><HolderDocument holder={{kind:"manager",id:itemId}}/></div>{/if}
          <div class="page-list manager-bands" class:page-waiting={holderPage.isPending}>
            <PageCardRow icon="flag" name="Goal" meta={item.goal.trim() ? undefined : "Not set"} data-goal-band>
              <div class="manager-goal">
                {#if item.goal.trim()}<MarkdownBlock text={item.goal} quiet="" />{:else}<p class="page-meta">No goal set.</p>{/if}
              </div>
            </PageCardRow>
            <ArtifactsBand owner={{kind:"manager",id:itemId}} />
          </div>
          </div>
      {/if}
    </ResourceState>
  {#snippet conversation()}
    {#if whole && content.data && (!content.data.id || content.data.id === itemId)}
      {@const persistenceKey = managerConversationKey(messageDraftKey(historyOwner), content.data.previous_manager_id)}
      <!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_static_element_interactions -->
      <div class="manager-conversation" class:page-arrives={bodyComesLate} onclick={showPageBehind}>
      <LiveConversation {historyOwner}
        bind:conversationState
        conversationId={selectedConversationId}
        {persistenceKey}
        uploadOwner={historyOwner}
        readOnly={selectedPastConversationId !== null || archivedAt !== null}
        readOnlyNotice={selectedPastConversationId === null && archivedAt !== null ? archivedNotice : undefined}
        bind:selectedPastConversationId
        label="Manager"
        answerShowsOnPage={page === "package"}
        title={workspace.data?.title ?? null}
        composerPlaceholder={workspace.data?.title ? `Message ${linkLabels(workspace.data.title)}…` : "Message this manager…"}
        bind:backends
        startValues={startValues.data ?? null}
        cloud={selectedPastConversationId === null ? workspace.data?.cloud : null}
        senderLabel="owner"
        {sendMessage}
        onNewConversation={newConversation}
        onSaveAccount={(choice) => mutateJson(`/api/managers/${encodeURIComponent(itemId)}/launch-defaults`, { method: "PUT", body: choice })}
      />
      </div>
    {/if}
  {/snippet}
</ManagerFrame>

<style>
  .manager-bands.page-waiting { visibility:hidden; }
  .manager-conversation { display:flex; flex-direction:column; flex:1; min-height:0; min-width:0; }
  .manager-workers, .manager-content { margin-top:var(--page-section-gap); }
  .manager-bands { margin-top:var(--page-section-gap); }
  .manager-goal { padding:var(--cv-s1) var(--list-pad) var(--cv-s2) var(--list-inset); font-size:var(--type-body); line-height:var(--leading-body); color:var(--tone-primary); max-width:var(--page-prose-measure); }
  .manager-archived { display:inline-flex; flex-wrap:wrap; align-items:center; justify-content:center; gap:var(--space-2) var(--space-3); }
  .manager-goal p { margin:0; }
  .manager-workers :global(summary:focus-visible) { outline:var(--focus-width) solid var(--focus-ring); outline-offset:2px; }
</style>

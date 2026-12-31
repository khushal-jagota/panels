<script lang="ts">
  import { reviewerLabel } from "../lib/ceilingHolder";
  import { BACKLOGGED } from "../../../server/tickets/logic/status_presentation";
  import { CHIEF_LABEL } from "../../../server/shared/identity.ts";
  import { linkLabels } from "../lib/markdownLinks";
  import { messageDraftKey } from "../lib/conversation/composerDraft";
  import { postOwnerSend } from "../lib/conversation/ownerSend";
  import { isBrokenTicket } from "../lib/ticketIntegrity";
  import { EXTERNAL_LOCALE } from "../lib/ticketMachines";
  import ConnectGitHubLink from "../components/connections/ConnectGitHubLink.svelte";
  import MachineStatus from "../components/machines/MachineStatus.svelte";
  import MachineIdentity from "../components/machines/MachineIdentity.svelte";

  import { onDestroy, tick, untrack } from "svelte";
  import { createQuery } from "@tanstack/svelte-query";
  import { mutateJson, mutateJsonAndWaitForScreen } from "../lib/mutate";
  import { readNow } from "../lib/resourceVersions/refresh";
  import { FAILED_READ_RETRY_MS } from "../lib/resourceVersions/config";
  import type { TicketState } from "../lib/ticketWorkspace/contracts";
  import type { TicketValue } from "../lib/navigation/contracts";
  import { queries } from "../lib/queryCatalogue";
  import { navigationApplication } from "../lib/navigation/application.svelte";
  import { navigationConversationSignal, type NavigationTicketMasthead } from "../lib/navigation/presentation";
  import { rowAheadOfRead, settledFieldEdit, settledPartsEdit, ticketSection, ticketSectionFacts, ticketSectionFieldState } from "../lib/ticketSection";

  import { workspaceAddress } from "../lib/workspaceAddress";
  import { errorCode, labelize, workerTypeName } from "../lib/ui";
  import { afterFailWords, canSendBack, isCommandStage } from "../lib/lifecycle";
  import ConversationSignalMark from "../components/ConversationSignalMark.svelte";
  import { conversationDock } from "../lib/conversation/layout/dock";
  import LiveConversation from "../components/conversation/LiveConversation.svelte";
  import { createConversationDismissal } from "../lib/conversation/dismissal";
  import type { ConversationState } from "../lib/conversation/conversationState";
  import { returningConversationState } from "../lib/pageSwipe/pagePlace.svelte";
  import { initialTicketConversationState } from "../lib/conversation/ticketConversationState";
  import {
    type DeliveredMessage,
    type OwnerSendBody
  } from "../lib/conversation/wire";
  import BriefConfiguration from "../components/BriefConfiguration.svelte";
  import CommandApprovalStep from "../components/CommandApprovalStep.svelte";
  import CloudSetupStep from "../components/cloud/CloudSetupStep.svelte";
  import StageReviewer from "../components/StageReviewer.svelte";
  import ErrorLine from "../components/ErrorLine.svelte";
  import InlineEdit from "../components/InlineEdit.svelte";
  import ResourceState from "../components/ResourceState.svelte";
  import TicketLifecycleControls from "../components/TicketLifecycleControls.svelte";
  import CloudProblemLine from "../components/cloud/CloudProblemLine.svelte";
  import WorkerErrorLine from "../components/WorkerErrorLine.svelte";
  import { WorkerRestart, provideWorkerRestart } from "../lib/workerRestart.svelte";
  import type { InlineEditDraft } from "../lib/inlineEditDraft";
  import ReturnedDecision from "../components/ReturnedDecision.svelte";
  import { forgetReturnedDecisions, returnedDecisions } from "../lib/review/decision";
  import { keepsPage, kept } from "../lib/keptPage.svelte";
  import TicketStageSection from "../components/TicketStageSection.svelte";
  import ArtifactPreview from "../components/ArtifactPreview.svelte";
  import CodeBand from "../components/CodeBand.svelte";
  import PageCardRow from "../components/pageKit/PageCardRow.svelte";
  import ArtifactsBand from "../components/ArtifactsBand.svelte";
  import WorkerProposalCard from "../components/WorkerProposalCard.svelte";
  import { createArtifactOnThePage } from "../lib/artifactOnThePage.svelte";
  import { artifactForPressOnThePage } from "../lib/managedArtifactPress";
  import { proposalAnswers } from "../lib/htmlAnswersKept.svelte";
  import { proposalContentIdentity } from "../lib/review/proposalState";
  import { type ViewerTarget } from "../lib/filePreview";
  import PageLine from "../components/pageHeader/PageLine.svelte";
  import ArchivedNotice from "../components/ArchivedNotice.svelte";
  import PageRecap from "../components/pageHeader/PageRecap.svelte";
  import { readPage } from "../lib/pageReads";
  import { createPageBody } from "../lib/pageBody.svelte";
  import PageBodyPlaceholder from "../components/PageBodyPlaceholder.svelte";

  let {
    id,
    // The artifact this screen is showing, when the host keeps that in its address, and
    // the way to write it there. The Workspace supplies both; without them, the screen
    // holds the value itself.
    requestedConversationId = null,
    openFile = null,
    onOpenFile = null
  }: {
    id: string;
    requestedConversationId?: string | null;
    openFile?: ViewerTarget | null;
    onOpenFile?: ((file: ViewerTarget | null) => void) | null;
  } = $props();
  const stableId = untrack(() => id);
  keepsPage(`ticket:${stableId}`);
  const slowedDownOpen = kept("slowed-down:open", false);

  const navigation=(()=>{
    const context=navigationApplication();
    if(!context) throw new Error('Ticket masthead requires the application navigation owner');
    return context;
  })();

  let mastheadElement=$state<HTMLElement | null>(null);
  let screenElement=$state<HTMLElement | null>(null);
  let currentView=$derived(navigation.selectors.effective);
  let currentMasthead=$derived(currentView ? navigation.presentationFor(currentView).ticketMastheadsById.get(stableId) : undefined);
  const ticketQuery = queries.workspaceTicket(stableId);
  const openedAt = Date.now();
  // A failed read is read again by itself, because no change of the Ticket has to follow it.
  const ticket = createQuery(() => ({ ...ticketQuery,
    refetchInterval: ({ state }) => state.status === "error" && errorCode(state.error) !== "not_found" ? FAILED_READ_RETRY_MS : false }));
  const healthyTicket = $derived(ticket.data && !isBrokenTicket(ticket.data) ? ticket.data : undefined);
  // Whether the server sent the Ticket on this visit. Before that, the copy of an earlier visit can
  // be old. `isFetchedAfterMount` does not say this: a failed read sets it too.
  const answered = $derived(ticket.dataUpdatedAt > openedAt || (ticket.isSuccess && ticket.fetchStatus === "idle"));
  const sidebarRow = $derived.by(() => {
    const record = currentView ? navigation.presentationFor(currentView).rawTicketsById.get(stableId) : undefined;
    return record && !("integrity_error" in record.value) ? record.value as TicketValue & TicketState : undefined;
  });
  /** The title, line and state come from the sidebar until the server answers, and then from the read. */
  const fromSidebar = $derived(answered && healthyTicket ? undefined : sidebarRow);
  let brokenTicket = $derived(isBrokenTicket(ticket.data) ? ticket.data : undefined);
  // An earlier copy does not show if its stage or proposal is another one, or if the sidebar cannot
  // say. So no decision goes out on it.
  const oldCopy = $derived(healthyTicket !== undefined && !answered && (sidebarRow === undefined || healthyTicket.stage !== sidebarRow.stage
    || (healthyTicket.pending_proposal?.proposal_id ?? null) !== (sidebarRow.proposal_field === null ? null : sidebarRow.proposal_id)));
  let pageState = $derived<TicketState | undefined>(fromSidebar ?? healthyTicket);
  let conversationId = $derived((fromSidebar ?? healthyTicket ?? sidebarRow)?.conversation_id ?? null);
  let masthead = $derived.by((): NavigationTicketMasthead | undefined => {
    const conversation_signal = navigationConversationSignal(currentView, conversationId);
    if (fromSidebar || !healthyTicket) return currentMasthead && { ...currentMasthead, conversation_signal };
    return { id: stableId, machine_id: healthyTicket.machine_id, locale: healthyTicket.locale, title: healthyTicket.title,
      worker_type: healthyTicket.worker_type, workflow_label: healthyTicket.workflow?.label,
      manager: healthyTicket.manager_id === null ? CHIEF_LABEL : healthyTicket.manager_title ?? "Manager",
      managerOwner: healthyTicket.manager_id === null ? { kind: "chief" } : { kind: "manager", id: healthyTicket.manager_id },
      conversation_id: conversationId, conversation_signal, worker_setup: healthyTicket.worker_setup };
  });
  // The sidebar hears of a change first. The page then reads at once, and does not wait for the
  // next revision check.
  let readFor: string | null = null;
  $effect(() => {
    const ahead = answered && healthyTicket && sidebarRow ? rowAheadOfRead(sidebarRow, healthyTicket) : null;
    if (ahead === null || ahead === readFor) return;
    readFor = ahead;
    readNow(ticketQuery.queryKey);
  });
  const machineHealth = createQuery(() => ({...queries.executorHealth(masthead?.machine_id ?? ""), enabled: masthead?.locale === EXTERNAL_LOCALE}));
  // One restart for the red line and the conversation's "Not delivered" line.
  const workerRestartAction = new WorkerRestart(() => stableId, () => Boolean(healthyTicket?.worker_error_reason) && !isCommandStage(healthyTicket));
  provideWorkerRestart(workerRestartAction);
  // What a conversation for this Ticket's worker would start on, asked of the server
  // because the server is what resolves it: the Worker type's launch defaults and
  // whatever this Ticket last ran on, through the same code that will create it.
  const conversationStartValues = createQuery(() =>
    queries.ticketConversationStartValues(stableId)
  );
  let manifestMissingWorkerType = $derived(Boolean(healthyTicket && !healthyTicket.workflow));
  let sectionConfiguration=$derived(healthyTicket?.workflow);
  let section=$derived(ticketSection(healthyTicket,sectionConfiguration));
  let sectionFacts=$derived(section ? pageState && ticketSectionFacts(section,pageState,masthead?.conversation_signal ?? {}) : undefined);
  let selectedPastConversationId=$state<string | null>(null);
  let shownConversationId=$derived(selectedPastConversationId ?? conversationId);
  // The Ticket owns its conversations, so its conversation menu offers the earlier ones.
  let historyOwner=$derived({ kind: "ticket" as const, id: stableId });
  let openReview=$derived(healthyTicket?.review_conversations?.find((review) => review.conversation_id === selectedPastConversationId));
  const askForRow = () => navigation.owner.setDemand("ticket", {
    selected: historyOwner,
    selected_conversation_id: openReview ? null : selectedPastConversationId, windows: []
  });
  // Asked before the last page goes, so that the sidebar keeps the row that this page starts from.
  untrack(askForRow);
  $effect(askForRow);
  // The page draws its line, title and composer at once from what the sidebar holds. The rest
  // waits for what the page reads (lib/pageReads) and comes in one piece: at once when the reads
  // are done before the page draws, as usual after a pointer rests on the link, or with a short
  // fade when they come after it.
  const body = createPageBody(readPage({ markedTicketId: stableId, openManagerId: null, chiefMarked: false }, navigation), () => Boolean(section) && !oldCopy);
  const bodyComesLate = $derived(body.comesLate);
  let whole = $derived(body.whole);
  let routeMounted = true;
  onDestroy(() => {
    routeMounted = false;
    navigation.owner.setDemand("ticket", undefined);
  });
  let requestedConversationApplied: string | null | undefined;
  $effect(() => {
    if (!pageState || requestedConversationApplied === requestedConversationId) return;
    requestedConversationApplied = requestedConversationId;
    selectedPastConversationId = requestedConversationId && requestedConversationId !== conversationId ? requestedConversationId : null;
    if (requestedConversationId) conversationState = "opened";
  });
  // Use the assigned Manager’s saved title in the ceiling picker.
  const archivedAt = $derived(healthyTicket?.manager_archived_at ?? null);
  let ticketManager = $derived(
    section?.detail.manager_id
      ? {
          id: section.detail.manager_id,
          title: section.detail.manager_title || "Manager"
        }
      : null
  );

  let headerError = $state<unknown>(null);

  /** How far open this page's conversation is.
   *
   * The state a conversation opens in belongs to the page that shows it. A Ticket at a Paired stage
   * opens full, and every other Ticket opens at rest. The person moves it from there and
   * the conversation writes back here when they do.
   */
  let conversationState = $state<ConversationState>(returningConversationState() ?? "rest");
  /** Seed the conversation once from the status at the start of this Ticket visit.
   *
   * A live status change is not a new visit. After the seed, only the person's expand,
   * collapse, and dismissal actions change this state. The route remounts this component
   * for another Ticket, so that Ticket receives its own seed.
   */
  let seededConversationStateFromStatus = false;
  $effect(() => {
    const ownership = fromSidebar ? fromSidebar.stage_ownership : oldCopy ? undefined : section?.record.value.stage_ownership;
    if (ownership === undefined || seededConversationStateFromStatus) return;
    seededConversationStateFromStatus = true;
    conversationState = returningConversationState() ?? (requestedConversationId ? "opened" : initialTicketConversationState(ownership));
  });

  const dismissal = createConversationDismissal(() => { conversationState = "rest"; });
  const dismissOutsideConversation = dismissal.surface;

  /** The artifact this screen is showing, kept in the address when the host keeps one. */
  let heldFile = $state<ViewerTarget | null>(null);
  const artifact = createArtifactOnThePage({
    shown: () => (onOpenFile ? openFile : heldFile),
    keep: (file) => { if (onOpenFile) onOpenFile(file); else heldFile = file; },
    conversationState: () => conversationState,
    dismissConversation: () => { conversationState = "rest"; },
    root: () => screenElement
  });
  /** The current stage's proposal, when one waits. A link inside it opens its artifact with
   *  the note and decisions under it, in place of the conversation. */
  let pageProposal = $derived(section && !oldCopy && section.detail.pending_proposal?.field === section.record.value.gating_field ? section.detail.pending_proposal : null);
  let pageProposalKey = $derived(pageProposal ? proposalContentIdentity(pageProposal) : null);
  /** A decision that came back when no proposal waits here any more. The page shows it, so it goes when the page does. */
  const returnedHere = $derived(pageProposal ? undefined : $returnedDecisions.find(decision => decision.ticketId === stableId));
  let returnedShown: string | undefined;
  $effect(() => { returnedShown = section && whole ? returnedHere?.operationId : undefined; });
  onDestroy(() => { if (returnedShown) forgetReturnedDecisions(({ operationId }) => operationId === returnedShown); });
  let notedProposalKey: string | null = null;
  let proposalBarDetached = $state(false);
  $effect(() => {
    const key = pageProposalKey;
    untrack(() => {
      if (key === notedProposalKey) return;
      const replaced = notedProposalKey !== null;
      notedProposalKey = key;
      if (!replaced) return;
      // A decided or replaced proposal detaches its bar while keeping the artifact open.
      if (artifact.origin === "proposal") proposalBarDetached = true;
    });
  });
  $effect(() => {
    if (!artifact.shown || artifact.origin !== "proposal") proposalBarDetached = false;
  });
  function claimTicketArtifactPress(event: MouseEvent): void {
    if (artifactForPressOnThePage(event)) proposalBarDetached = false;
    artifact.claimPress(event);
  }
  // What became of an action from the page's menu, shown under the recap.
  let cleanupNote = $state<string | null>(null);
  let actionError = $state<unknown>(null);
  const fieldDrafts = new Map<string, InlineEditDraft>();
  function fieldDraft(name: string): InlineEditDraft {
    let draft = fieldDrafts.get(name);
    if (!draft) {
      const created = $state<InlineEditDraft>({ value: null, error: null, saving: false });
      draft = created; fieldDrafts.set(name, draft);
    }
    return draft;
  }

  /** Start this Ticket's conversation, so the first message has somewhere to go.
   *
   * The readiness loop starts one when it has a step to send; this is what happens when a
   * person gets there first. The reply carries the Ticket, so the id comes back from the
   * same write that made the link.
   */
  async function sendToTicketWorker(body: OwnerSendBody): Promise<DeliveredMessage> {
    return postOwnerSend(`/api/tickets/${stableId}/conversation/send`, body);
  }

  /** New: the old conversation is killed and the Ticket stops pointing at it. The next
   *  message starts a fresh one, through the same door as the first one ever did. */
  async function resetTicketConversation(): Promise<void> {
    await mutateJsonAndWaitForScreen(`/api/tickets/${stableId}/conversation/reset`, { method: "POST"});
  }

  async function patch(body: Record<string, unknown>): Promise<unknown> {
    return mutateJson(`/api/tickets/${stableId}`, {method:"PATCH",body});
  }

  function saveScope(body: Record<string, unknown>): Promise<unknown> {
    return mutateJson(`/api/tickets/${stableId}`, { method: "PATCH", body});
  }

  async function updateScope(body: Record<string, unknown>): Promise<void> {
    headerError = null;
    try {
      await saveScope(body);
    } catch (err) {
      headerError = err;
      throw err;
    }
  }

  function saveSettled(body: ReturnType<typeof settledFieldEdit> | ReturnType<typeof settledPartsEdit>): Promise<unknown> {
    return mutateJsonAndWaitForScreen(`/api/tickets/${stableId}`, { method: "PATCH", body });
  }

  // The composer names the worker from the sidebar's record, so it reads the same before and
  // after the Ticket's own record comes.
  function conversationEmployeeLabel(): string {
    return /(?:er|or)$/i.test(mastheadTypeLabel) ? mastheadTypeLabel : `${mastheadTypeLabel} worker`;
  }

  async function removeBlocker(blockerTicketId: string): Promise<void> {
    headerError = null;
    try {
      await mutateJson(
        `/api/collections/blockers/${encodeURIComponent(stableId)}/${encodeURIComponent(blockerTicketId)}`,
        { method: "DELETE"}
      );
    } catch (err) {
      headerError = err;
    }
  }
  let mastheadTypeLabel=$derived(masthead ? workerTypeName(masthead.workflow_label ?? (healthyTicket?.worker_type === masthead.worker_type ? healthyTicket?.workflow?.label : null) ?? (masthead.worker_type ? labelize(masthead.worker_type) : 'Custom workflow')) : '');

  // The pointer footprint belongs to the mounted pane, independent of section controls.

  let sectionElement=$state<HTMLElement | null>(null);

</script>

{#snippet archivedNotice()}<ArchivedNotice managerId={healthyTicket!.manager_id!} archivedAt={archivedAt!} withManager />{/snippet}
{#snippet reviewNotice()}{reviewerLabel(openReview!.reviewer)} reviews in this conversation, read only{/snippet}
<svelte:window onkeydown={artifact.closeOnEscape} />

<!-- The catcher for links to managed files sits on the whole screen, so a file opens in
     place wherever it was written: a Ticket field, the recap, or the conversation. -->
<!-- The links inside keep their own keyboard behaviour: Enter on a link raises this same
     event, so the catcher needs no key handling of its own. -->
<!-- svelte-ignore a11y_no_static_element_interactions -->
<!-- svelte-ignore a11y_click_events_have_key_events -->
<section
  bind:this={screenElement}
  class="ticket-screen"
  data-screen="ticket"
  data-ticket-id={stableId}
  data-stage={oldCopy ? undefined : section?.record.value.stage}
  onclick={claimTicketArtifactPress}
>
  {#if brokenTicket}
    <div class="ticket-page" data-broken-ticket>
      <main class="ticket-doc" data-page-scroll>
        <header class="ticket-head">
          <p class="worker-eyebrow">Broken task</p>
          <h1 class="ticket-title">{linkLabels(brokenTicket.title)}</h1>
        </header>
        <ErrorLine error={{message:brokenTicket.integrity_error.reason}} />
      </main>
    </div>
  {:else}
  <ResourceState shape="document" layout="fill" error={ticket.error} loading={!masthead} hasData={Boolean(masthead)} loadingText="Loading task...">
    {#if healthyTicket && manifestMissingWorkerType}
      <div class="ticket-page" data-ticket-manifest-error>
        <ErrorLine
          error={{ code: "invalid_workflow", message: "This task’s steps can’t load." }}
        />
      </div>
    {:else if masthead}
      <div class="ticket-page" data-page-body-waiting={body.waiting} use:conversationDock use:dismissOutsideConversation>
      <div class="ticket-reading">
      <main class="ticket-doc" data-page-scroll>
        <header bind:this={mastheadElement} class="ticket-head" data-ticket-masthead-id={masthead.id} data-ticket-locale={masthead.locale}>
          <!-- Every page has one line above its title: where it lives, and its menu. -->
          <PageLine facts={[masthead.manager, mastheadTypeLabel]} factOwner={masthead.managerOwner}
            stateFact={archivedAt !== null ? "Archived" : pageState?.group === "backlog" ? BACKLOGGED : null}>
            <!-- Where the Ticket runs leads the line, as its icon alone; the machine's name is
                 the mark's accessible name and tooltip. -->
            {#snippet mark()}<MachineIdentity savedName={ticket.data?.machine_name} machineId={masthead.machine_id} locale={masthead.locale} />{/snippet}
            {#snippet controls()}{#if section && whole}<TicketLifecycleControls ticket={section.detail} terminal={section.record.value.terminal}
              machineId={masthead.machine_id} locale={masthead.locale} bind:cleanupNote bind:error={actionError} />{/if}{/snippet}
          </PageLine>
          <div class="ticket-title-row">
            <!-- The title carries no status mark: the conversation dock shows working and unread. -->
            <div class="ticket-title">
              <h1 class="page-title ticket-title-text" data-page-title><InlineEdit
                value={masthead.title}
                placeholder="Untitled"
                onSave={(raw) => patch({ title: raw })}
              /></h1>
            </div>
            {#if whole && healthyTicket}
            {@const detail = healthyTicket}
            <div class:page-arrives={bodyComesLate}>
            <PageRecap kind="ticket" id={stableId} recap={detail.recap ?? ""}
              times={{updatedAt: detail.recap_updated_at ?? null, requestedAt: detail.recap_requested_at ?? null}}
              stageChanged={Boolean(detail.recap_stage_changed)}
              onSave={(raw) => mutateJsonAndWaitForScreen(`/api/tickets/${stableId}`, {method: "PATCH", body: {recap: raw}})}>
              {#snippet outcomes()}
                {#if cleanupNote}<p class="ticket-action-note" role="status" data-worker-cleanup-result>{cleanupNote}</p>{/if}
                {#if actionError}<ErrorLine error={actionError} />{/if}
              {/snippet}
            </PageRecap>
            </div>
            {/if}
          </div>
          {#if masthead.locale === EXTERNAL_LOCALE && !healthyTicket?.cloud}<MachineStatus savedName={ticket.data?.machine_name} machineId={masthead.machine_id} health={machineHealth.isError ? undefined : machineHealth.data} ticket={{group: sectionFacts?.group, locale: masthead.locale, conversation_signal: masthead.conversation_signal}} />{/if}
          {#if whole && healthyTicket}
          {@const detail = healthyTicket}
          <div class:page-arrives={bodyComesLate}>
          {#if detail.blocker_summary?.blocked_by.length}
            <div class="ticket-blockers" data-blocker-summary>
              <span class="ticket-blocker-heading">Blocked by</span>
              {#each detail.blocker_summary.blocked_by as blocker}
                <span class="ticket-blocker-chip" data-blocker-chip={blocker.ticket_id}>
                  <a class="ticket-blocker-link" href={blocker.href}>{linkLabels(blocker.title)}</a>
                  {#if blocker.archived}<span class="ticket-blocker-archived">Archived</span>{/if}
                  <button
                    type="button"
                    class="ticket-blocker-remove"
                    data-remove-blocker={blocker.ticket_id}
                    aria-label={`Remove blocker ${linkLabels(blocker.title)}`}
                    onclick={() => void removeBlocker(blocker.ticket_id)}
                  >×</button>
                </span>
              {/each}
            </div>
          {/if}
          <CloudProblemLine cloud={detail.cloud} owner={{kind:"ticket",id:detail.id}} machineId={detail.machine_id ?? ""} conversationId={detail.conversation_id} agent={detail.employee_backend} isDone={section?.record.value.terminal} />
          {#if archivedAt === null}<WorkerErrorLine ticket={detail} restart={workerRestartAction} />{/if}
          {#if detail.github_wait}<p class="github-wait" role="status" data-github-wait>{detail.github_wait}. {#if detail.github_wait.includes("sign-in to GitHub")}<ConnectGitHubLink />{:else}It starts by itself after that.{/if}</p>{/if}
          {#if headerError}<ErrorLine error={headerError} />{/if}
          </div>
          {:else if ticket.error && !whole}<ErrorLine error={ticket.error} />{/if}
        </header>

        {#if body.placeholder}<PageBodyPlaceholder loadingText="Loading task..." />{/if}
        {#if section && whole}
        {@const detail=section.detail}
        {@const lc=section.lifecycle}
        <div bind:this={sectionElement} class="ticket-col" class:page-arrives={bodyComesLate} data-ticket-section={section.record.id} data-section-stage={section.record.value.stage}>
          {#if returnedHere}<div class="returned"><ReturnedDecision decision={returnedHere} /></div>{/if}
          <div class="page-list ticket-steps">
            {#each lc.fieldIds as name (`${stableId}:${name}`)}
              {@const current = name === section.record.value.gating_field}
              {#snippet reviewer()}
                <StageReviewer stage={lc.gatedStage[name]} stageLabel={lc.fieldLabel[name]} {detail}
                  pending={current && !!detail.pending_proposal} save={current && detail.pending_proposal ? saveScope : updateScope} />
              {/snippet}
              {#snippet work()}
                {#if sectionFacts?.agent_state === "running_command"}<p class="command-running" role="status" data-command-running>Running command</p>{/if}
                {#if detail.employee_configuration_editable}<BriefConfiguration {detail} />{/if}
                <CloudSetupStep ticket={detail} />
                <CommandApprovalStep ticketId={detail.id} />
              {/snippet}
              <TicketStageSection {name} archived={archivedAt !== null} afterFail={afterFailWords(detail, lc.gatedStage[name])} ticketId={stableId} draft={fieldDraft(name)} value={detail.field_values[name]}
                approval={detail.field_approvals?.[name]} note={detail.sent_back_notes?.[name]} stageState={ticketSectionFieldState(section,sectionFacts ?? {group:"empty"},name)}
                lifecycle={lc} ticketStage={detail.stage} {work}
                proposalCard={current && pageProposal ? {
                  ticketId: stableId, conversationId: detail.conversation_id, proposal: pageProposal, lifecycle: lc,
                  stage: detail.stage, ceiling: detail.ceiling, holder: detail.ceiling_holder, manager: ticketManager,
                  canReturn: canSendBack(detail), briefDetail: detail,
                  onAccept: async () => {}, onReturn: async () => {}
                } : undefined}
                reviews={detail.review_conversations?.filter((review) => review.stage === lc.gatedStage[name])}
                onOpenReview={(id) => { selectedPastConversationId = id; conversationState = "opened"; }}
                {reviewer} live={current && sectionFacts ? {...sectionFacts, stage_display:sidebarRow?.stage === detail.stage && sidebarRow.group === sectionFacts.group ? sidebarRow.stage_display : undefined, id:detail.id, title:detail.title, stage:detail.stage, is_backlogged:sectionFacts.group === "backlog", blocked:sectionFacts.group === "blocked", conversation_id:conversationId, machine_id:detail.machine_id, locale:detail.locale} : undefined}
                onSaveValue={(raw, replaced) => saveSettled(settledFieldEdit(name, raw, replaced))}
                onSaveParts={(raw, replaced) => saveSettled(settledPartsEdit(name, raw, replaced))} partDraft={(key) => fieldDraft(`${name} ${key}`)} />
            {/each}
          </div>
          <div class="page-list worker-bands">
            <CodeBand ticketId={stableId} ticketReadAt={ticket.dataUpdatedAt} />
            <ArtifactsBand owner={{ kind: "ticket", id: detail.id }} />
            {#if detail.slowed_down?.length}
              <PageCardRow icon="flag" name="What slowed this down" bind:open={slowedDownOpen.value} data-slowed-down
                meta={`${detail.slowed_down.length} ${detail.slowed_down.length === 1 ? "thing" : "things"}`}>
                <ul class="slowed-down">
                  {#each detail.slowed_down as thing, index (index)}<li>{linkLabels(thing)}</li>{/each}
                </ul>
              </PageCardRow>
            {/if}
          </div>
        </div>
        {/if}
      </main>
      {#if artifact.shown}
        <ArtifactPreview
          registerArtifactFrame={dismissal.registerArtifactFrame}
          target={artifact.shown}
          reloadSignal={artifact.reloadSignal}
          bind:element={artifact.element}
          history={artifact.history}
          onRefresh={artifact.refresh}
          onClose={() => void artifact.close()}
          revealed={artifact.revealed}
          onReveal={artifact.reveal}
          answersTo={artifact.origin === "proposal" ? pageProposal ? proposalAnswers(stableId, pageProposal) : section && !oldCopy ? null : ""
            : artifact.origin === "conversation" || artifact.shown.kind === "conversation-file" ? { kind: "ticket", id: stableId } : null}
          bar={artifact.origin === "proposal" && pageProposal && !proposalBarDetached && archivedAt === null ? proposalBar : undefined}
        />
      {/if}
      {#snippet proposalBar()}
        {#if section && pageProposal}
          {#key pageProposalKey}
            <WorkerProposalCard conversationId={section.detail.conversation_id} composerOnly briefDetail={section.detail} ticketId={stableId} proposal={pageProposal} lifecycle={section.lifecycle} stage={section.detail.stage}
              ceiling={section.detail.ceiling} holder={section.detail.ceiling_holder} manager={ticketManager} canReturn={canSendBack(section.detail)}
              onAccept={async () => { if (routeMounted) artifact.close(); }}
              onReturn={async () => { if (routeMounted) artifact.close(); }} />
          {/key}
        {/if}
      {/snippet}
      </div>
      <div
        class="conversation-layer"
        data-conversation-layer-host
        data-artifact-origin="conversation"
      >
        <div class="conversation-column">
          <LiveConversation savedMachineName={ticket.data?.machine_name} machineId={masthead.machine_id} locale={masthead.locale}
            bind:conversationState
            waitingOnPage={selectedPastConversationId === null && archivedAt === null && pageProposal && sectionFacts?.awaiting_approval ? "approval" : null}
            conversationId={shownConversationId}
            {historyOwner}
            bind:selectedPastConversationId
            workerSetup={selectedPastConversationId === null ? masthead.worker_setup : null}
            cloud={selectedPastConversationId === null ? healthyTicket?.cloud : null}
            runningCommand={selectedPastConversationId === null && sectionFacts?.agent_state === "running_command"}
            readOnly={selectedPastConversationId !== null || archivedAt !== null}
            readOnlyNotice={openReview ? reviewNotice : selectedPastConversationId === null && archivedAt !== null ? archivedNotice : undefined}
            persistenceKey={messageDraftKey(historyOwner)}
            uploadOwner={historyOwner}
            label={mastheadTypeLabel}
            title={masthead.title || conversationEmployeeLabel()}
            subtitle={masthead.title ? conversationEmployeeLabel() : null}
            composerPlaceholder={`Message ${conversationEmployeeLabel()}...`}
            startValues={conversationStartValues.data ?? null}
            senderLabel="owner"
            sendMessage={sendToTicketWorker}
            onNewConversation={resetTicketConversation}
          />
        </div>
      </div>
    </div>
    {/if}
  </ResourceState>
  {/if}
</section>

<style>
  .ticket-col { padding-top:0; }
  .command-running { margin:0; color:var(--tone-secondary); }
  .slowed-down { margin:0; padding:var(--cv-s2) var(--list-pad) var(--cv-s3) calc(var(--list-inset) + var(--cv-s4)); font:var(--list-row); color:var(--cv-t2); }
  .github-wait { margin:var(--space-3) 0 0; color:var(--tone-secondary); }
  .ticket-doc { scrollbar-gutter:auto; isolation:isolate; }
  .ticket-head { padding-top:var(--page-top); }
  .ticket-title-row { display:block; }
  /* On a phone the line above the title stands in the page. */
  @media (max-width:720px) { .ticket-title-row { margin-top:var(--space-1); } }
  /* The title and the line under it hold the head's height; the body starts under it. */
  @media (min-width:721px) {
    .ticket-title-row { min-height:var(--page-head-height); }
    .ticket-col { padding-top:var(--page-body-gap); }
    .ticket-col > :global(:first-child) { margin-top:0; }
  }
  .ticket-action-note { margin:var(--space-2) 0 0; color:var(--tone-tertiary); font-size:var(--type-small); line-height:18px; }

  .ticket-title { display:flex; align-items:flex-start; gap:var(--space-3); }
  .ticket-title-text { min-width:0; margin:0; }
  .ticket-title :global(.ed) { font:inherit; color:var(--tone-strong); }
  .ticket-head :global([data-recap]) { max-width:var(--page-prose-measure); font-family:var(--font-ui); font-size:var(--type-body); font-weight:var(--weight-body); line-height:var(--leading-body); color:var(--tone-primary); }
  .ticket-head :global([data-recap] .ed) { font:inherit; }
  .returned { margin-top:var(--space-6); }
  .ticket-steps { margin-top:var(--space-6); }
  .worker-bands { line-height:1.6; margin-top:var(--space-6); padding-bottom:var(--space-7); }
</style>

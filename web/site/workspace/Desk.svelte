<script>
  import { onDestroy, onMount, tick } from "svelte";
  import Tooltip from "../../src/components/Tooltip.svelte";
  import { offerLeftDrag } from "../../src/lib/phone/leftDrag";
  import { Deck, swipeCard } from "../../src/lib/review/deckMotion";
  import { startPhoneTravel, closeSidebar } from "../../src/lib/pageMove/travel.svelte";
  import { backends, workers, launchDefaults } from "./models";
  import { queries } from "../../src/lib/queryCatalogue";
  import { reviewSeams } from "../../src/lib/stage/seams";
  import { newOnPage, stopMissedPresses, tooEarly } from "../../src/lib/review/pressAim";
  import ConversationPane from "../../src/components/conversation/ConversationPane.svelte";
  import EmptyConversation from "../../src/components/conversation/EmptyConversation.svelte";
  import { conversationDock } from "../../src/lib/conversation/layout/dock";
  import { createConversationDismissal } from "../../src/lib/conversation/dismissal";
  import { sampleTransport } from "./transport";
  import { QueryClientProvider } from "@tanstack/svelte-query";
  import { provideNavigationApplication } from "../../src/lib/navigation/application.svelte";

  import PageTickets from "../../src/components/pageKit/PageTickets.svelte";
  import ArtifactsBand from "../../src/components/ArtifactsBand.svelte";
  import HolderPageHeader from "../../src/components/pageHeader/HolderPageHeader.svelte";
  import TicketLifecycleControls from "../../src/components/TicketLifecycleControls.svelte";
  import CommandMenu from "../../src/components/keyboard/CommandMenu.svelte";
  import ShortcutSheet from "../../src/components/keyboard/ShortcutSheet.svelte";
  import HeldKeys from "../../src/components/keyboard/HeldKeys.svelte";
  import { installWorkspaceKeys } from "../../src/lib/keyboard/workspace";
  import { registerShortcut } from "../../src/lib/keyboard/layer.svelte";
  import { pageBox, pressDecision } from "../../src/lib/keyboard/pageBox";
  import { enterSidebar } from "../../src/lib/keyboard/sidebar";
  import AddIPhone from "../../src/components/AddIPhone.svelte";
  import { addIPhone } from "../../src/lib/iphone/addIPhone.svelte";
  import SettingsSectionList from "../../src/components/settings/SettingsSectionList.svelte";
  import SettingsRoute from "../../src/routes/SettingsRoute.svelte";
  import DraftComposer from "../../src/components/conversation/DraftComposer.svelte";
  import { voiceNoteInBox } from "../../src/lib/conversation/voiceNotes.svelte";
  import { proposalNoteKey } from "../../src/lib/review/proposalState";
  import WorkerProposalCard from "../../src/components/WorkerProposalCard.svelte";
  import ReviewTicketCard from "../../src/components/ReviewTicketCard.svelte";
  import ReviewFinalState from "../../src/components/ReviewFinalState.svelte";
  import ReviewFinalSquare from "../../src/components/ReviewFinalSquare.svelte";
  import ReviewCount from "../../src/components/ReviewCount.svelte";
  import ReviewReplyInput from "../../src/components/ReviewReplyInput.svelte";
  import StageReviewer from "../../src/components/StageReviewer.svelte";
  import PageRecap from "../../src/components/pageHeader/PageRecap.svelte";
  import MachineIdentity from "../../src/components/machines/MachineIdentity.svelte";
  import InlineEdit from "../../src/components/InlineEdit.svelte";
  import HandHints from "../../src/components/keyboard/HandHints.svelte";
  import { hearAnswers, proposalAnswers } from "../../src/lib/htmlAnswersKept.svelte";
  import { frameSays } from "../../src/lib/proposalCard/frameWords";
  import { NEW_RETURN_LABEL, SKIPPED_RETURN_LABEL } from "../../src/lib/review/return";
  import PageLine from "../../src/components/pageHeader/PageLine.svelte";

  import BoardRoute from "../../src/routes/BoardRoute.svelte";

  import { currentPage, followPages } from "../../src/lib/pageMove/window";
  import { parseShellDestination } from "../../src/lib/shellDestination";

  import { visit } from "../../src/lib/pageMove/visit";
  import { workspaceAddress } from "../../src/lib/workspaceAddress";
  import ReviewDeck from "../../src/components/ReviewDeck.svelte";

  import TicketStageSection from "../../src/components/TicketStageSection.svelte";

  import { setContext } from "svelte";
  import { REVIEW_PASS_CONTEXT, REVIEW_PLACE_CONTEXT } from "../../src/lib/review/pass";
  import { stagePackageColour, wideLayout } from "../../src/lib/stage/frame.svelte";
  const deck = new Deck();
  const empty = { selection: { kind: "none" }, openFile: null };
  let locationPage = $state.raw(parseShellDestination("#/review"));
  let address = $derived(locationPage.workspace || empty);

  let { team: initialTeam, client } = $props();
  const team = $state(initialTeam);

  const user = { kind: "owner", id: "owner" };
  const stages = ["brief", "changes", "implementation", "consequences", "done"];
  const labels = {
    brief: "Brief",
    changes: "What Changes",
    implementation: "Implementation",
    consequences: "Consequences",
    done: "Done",
  };
  const gate = Object.fromEntries(stages.map((x) => [x, x]));
  const lifecycle = {
    gatedStage: gate,
    gatingField: gate,
    fieldLabel: labels,
    stageOrder: stages,
    ceilingRange: stages,
    stageLabel: labels,
    advance: {
      brief: "changes",
      changes: "implementation",
      implementation: "consequences",
      consequences: "done",
    },
    stageOwnershipMode: Object.fromEntries(stages.map((stage) => [stage, "worker"])),
    stageIsTerminal: { done: true },
  };
  const tasks = $state(
    [
      [
        1,
        "Film the demo video",
        "The first cut is 58 seconds. Show the new checkout first, then the order confirmation.",
        "changes",
      ],
      [1, "Draft the launch post", "I am writing the launch post around the new checkout."],
      [1, "Rewrite the billing emails", "I am checking the new copy against the refund policy."],
      [2, "Book the venue", "Three houses fit the dates. I would book Whitstable.", "changes"],
      [2, "Sort the trains", "I am comparing trains from London to Whitstable."],
      [3, "Answer the refund requests", "I am matching the requests to their orders."],
      [3, "Update the help page", "I am adding the new return dates."],
      [4, "Read the applications", "I am sorting portfolios by experience with mobile apps."],
    ].map(([m, title, summary, stage], i) => ({
      id: "t" + i,
      manager: team[m].id,
      title,
      summary,
      stage: stage || "implementation",
      group: stage ? "awaiting_approval" : "agent",
      state: stage ? "new" : "working",
      note: "",
      house: 0,
      reviewers: { ...(stage && { changes: user }), implementation: user, consequences: user },
      run: workers[i],
      proposal: stage
        ? { field: stage, body: summary, created_at: 1700000000 + i, proposal_id: i + 1 }
        : null,
      next: stage ? null : "implementation",
      holder: user,
    })),
  );
  for (const item of [...tasks, ...team.slice(1)]) {
    client.setQueryData(queries.artifactCatalogCount(item.manager ? "ticket" : "manager", item.id).queryKey, {
      files: 0,
    });
  }
  for (const t of tasks) {
    client.setQueryData(queries.workspaceTicket(t.id).queryKey, {
      body: {
        id: t.id,
        manager_id: t.manager,
        machine_id: "home",
        locale: "vps",
        stage: t.stage,
        workflow: { stages: stages.map((id) => ({ id, is_terminal: id === "done" })) },
      },
    });
    const values = {
      workspace_folder: null,
      backend_key: t.run.backendKey,
      model: t.run.model,
      reasoning_effort: t.run.reasoningEffort,
    };
    client.setQueryData(queries.ticketConversationStartValues(t.id).queryKey, { body: values });
    client.setQueryData(queries.ticketBackends(t.id, "home", "vps", values).queryKey, { body: backends });
  }
  setContext("sample-agents", new Map([...team, ...tasks].map((agent) => [agent.id, agent])));
  provideNavigationApplication(sampleTransport(team, tasks, labels));
  let page = $state("home"),
    manager = $state(team[0]),
    task = $state(tasks[3]),
    conversationState = $state("rest"),
    finalPage = $state(null),
    queue = $state([]),
    trail = $state([]),
    reviewingSkipped = $state(false),
    messages = $state({}),
    draft = $state("");
  let revisionUploads = $state([]);
  let attachmentReadBusy = $state(false);
  const voice = voiceNoteInBox(() =>
    page === "review" && task.proposal ? proposalNoteKey(task.id, task.proposal) : null,
  );
  const fresh = $derived(tasks.filter((t) => t.state === "new")),
    skipped = $derived(tasks.filter((t) => t.state === "skipped")),
    count = $derived(fresh.length + skipped.length);
  const reviewNew = $derived(
    fresh.length ? { label: NEW_RETURN_LABEL, shortcut: "reviewNew", run: () => begin(fresh) } : null,
  );
  const reviewSkipped = $derived(
    skipped.length
      ? { label: SKIPPED_RETURN_LABEL, shortcut: "reviewSkipped", run: () => begin(skipped) }
      : null,
  );
  setContext(REVIEW_PASS_CONTEXT, {
    action: () => (reviewingSkipped ? reviewNew : null),
    refresh: () => null,
  });
  const avatars = { chief: team[0], managers: team.slice(1) };
  const houses = ["Whitstable", "Rye", "Deal"];
  function choose(i) {
    task.house = i;
    hearAnswers(
      proposalAnswers(task.id, task.proposal),
      "venue",
      "Venue",
      frameSays("answers", {
        title: "Venue",
        fields: [["House", [houses[i]]]],
        initial: [["House", [houses[0]]]],
        hidden: [],
        form: 1,
      }),
      () => {},
    );
  }
  const owner = (m) => (m.id === "chief" ? { kind: "chief" } : { kind: "manager", id: m.id });
  const mgr = (t) => team.find((m) => m.id === t.manager);
  setContext(REVIEW_PLACE_CONTEXT, {
    facts: () => (page === "home" ? ["Review"] : [manager.title]),
    owner: () => (page === "home" ? null : owner(manager)),
  });
  const seams = $derived(
    page === "home"
      ? { final: fresh.length ? "new" : "quiet" }
      : page === "review"
        ? { card: task.id, colour: manager.colour }
        : null,
  );
  $effect(() => {
    stagePackageColour.current = page === "manager" || page === "task" ? manager.colour : null;
    reviewSeams.show(seams);
  });
  $effect.pre(() => {
    if (page === "review") {
      void task.id;
      newOnPage();
    }
  });
  $effect(() => stopMissedPresses((target) => !!target.closest("[data-review-card]")));
  function go(to, chat = "rest") {
    conversationState = chat;
    page = to;
    revisionUploads = [];
    draft = "";
  }
  function show(m) {
    visit(workspaceAddress(owner(m)));
  }
  function next(t = queue.shift()) {
    if (t) {
      task = t;
      manager = mgr(t);
      go("review");
    } else go("home");
  }
  // Only skipped cards can come back. Decisions leave the pass permanently.
  const cardBefore = $derived(
    trail.findLast((t) => t.state === "skipped" && (page === "home" || t !== task)),
  );
  function previous() {
    if (!cardBefore || (page !== "review" && page !== "home")) return enterSidebar();
    const before = cardBefore;
    trail = trail.filter((t) => t !== before);
    queue = queue.filter((t) => t !== before);
    if (page === "review") queue.unshift(task);
    deck.back = true;
    next(before);
    void tick().then(() => (deck.back = false));
  }
  function begin(rows) {
    reviewingSkipped = rows === skipped;
    queue = [...rows].reverse();
    if (locationPage.name !== "review") {
      visit("#/review");
      return;
    }
    next();
  }
  function update() {
    window.dispatchEvent(new Event("sample-update"));
  }
  function skip() {
    trail = [...trail.filter((t) => t !== task), task];
    task.state = "skipped";
    next();
  }
  $effect(() =>
    offerLeftDrag(() => {
      const card = document.querySelector("[data-deck-item]:not([data-deck-leaving])");
      return page === "review" && card ? swipeCard(card, deck, skip) : null;
    }),
  );
  const detail = $derived({
    id: task.id,
    manager_id: manager.id,
    manager_title: manager.title,
    stage_reviewers: task.reviewers,
    review_notes: task.reviewNotes,
    pending_proposal: task.proposal,
    ...launchDefaults(task.run),
    machine_id: "home",
    locale: "vps",
  });
  async function saveReviewers(body) {
    task.reviewers = { ...task.reviewers, ...body.stage_reviewers };
    if (body.review_note) task.reviewNotes = { ...task.reviewNotes, [task.stage]: body.review_note };
    const holder = task.reviewers[task.stage];
    if (task.proposal && holder) {
      task.holder = holder;
      task.group = holder.kind === "owner" ? "awaiting_approval" : "status_awaiting_approval";
      task.state = holder.kind === "owner" ? "new" : "delegated";
      if (page === "review" && task.state === "delegated") next();
    }
    update();
  }
  async function submit(id, field, decision) {
    const current = tasks.find((t) => t.id === id);
    const { next_ceiling, next_holder, message } = decision.body;
    current.note = message || "";
    current.state = "working";
    current.group = "agent";
    current.proposal = null;
    current.next = current.stage;
    if (decision.action === "approve") {
      current.next = next_ceiling;
      current.holder = next_holder;
      current.stage = "implementation";
      for (const stage of stages.slice(stages.indexOf(current.stage), stages.indexOf(next_ceiling)))
        current.reviewers[stage] = null;
      current.reviewers[next_ceiling] = next_holder;
    }
    update();
    return "went_through";
  }
  async function resolved() {
    if (page === "review") next();
  }
  const card = $derived(
    task.proposal && {
      ticketId: task.id,
      proposal: task.proposal,
      lifecycle,
      stage: task.stage,
      ceiling: task.stage,
      holder: task.holder,
      manager,
      briefDetail: detail,
      onScope: saveReviewers,
      submit,
      onAccept: resolved,
      onReturn: resolved,
    },
  );
  const dismissOutsideConversation = createConversationDismissal(() => {
    conversationState = "rest";
  }).surface;
  function appendMessage(id, content, mode, messageId) {
    messages[id] = [
      ...(messages[id] ?? []),
      {
        messageId,
        conversationId: id,
        restored: false,
        fate: { kind: "delivered" },
        sentAtUnixMilliseconds: Date.now(),
        senderLabel: "owner",
        content,
        mode,
      },
    ];
    conversationState = "opened";
  }
  function send() {
    if (!draft.trim()) return;
    const text = draft.trim();
    draft = "";
    appendMessage("chief", [{ piece: "text", text }], "queue", crypto.randomUUID());
    show(team[0]);
  }
  function destination(route) {
    // A keyboard round trip restores the card. Clicking Review starts at its summary.
    if (route.name !== "review" && locationPage.name === "review") {
      if (page === "review") queue.unshift(task);
      else queue = [];
      trail = [];
    }
    locationPage = route;
    const dest = route.workspace?.selection;
    if (dest?.kind === "ticket") {
      task = tasks.find((t) => t.id === dest.id);
      manager = mgr(task);
      go("task");
    } else if (dest?.kind === "manager" || dest?.kind === "chief") {
      manager = team.find((m) => m.id === dest.id) || team[0];
      go("manager", dest.kind === "chief" && page === "home" ? conversationState : "rest");
    } else if (dest?.kind === "none") {
      go("empty");
    } else if (route.name === "review") {
      queue = queue.filter((t) => t.state === "new" || t.state === "skipped");
      if (queue.length) next();
      else go("home");
    } else {
      go("settings");
    }
  }
  function selectReview(e) {
    e.preventDefault();
    closeSidebar();
    if (locationPage.name !== "review") {
      queue = [];
      visit("#/review");
    } else if (page === "home" && count) begin(fresh.length ? fresh : skipped);
    else go("home");
  }
  function intercept(e) {
    const a = e.target.closest("a[href]");
    if (!e.defaultPrevented && a?.getAttribute("href")?.startsWith("#/")) {
      e.preventDefault();
      visit(a.getAttribute("href"));
    }
  }
  onDestroy(startPhoneTravel());
  onMount(() => {
    const button = (selector) =>
      document.querySelector("[data-deck-item]:not([data-deck-leaving]) " + selector);
    const keysFree = () => !button('[data-reviewer-heading][aria-expanded="true"]');
    const active = () => page === "review" && keysFree() && !tooEarly();
    const stops = [
      installWorkspaceKeys(
        () => locationPage,
        () => false,
      ),
      registerShortcut({
        id: "box",
        available: () => locationPage.name === "review" && keysFree() && !!pageBox(),
        run: () => pageBox()?.focus({ preventScroll: true }),
      }),
      registerShortcut({
        id: "go",
        available: () => locationPage.name === "review" && keysFree(),
        run: () => {
          if (page === "home") (reviewNew ?? reviewSkipped)?.run();
          else if (active()) button("[data-accept]")?.focus({ preventScroll: true });
        },
      }),
      registerShortcut({
        id: "previous",
        available: () => locationPage.name === "review" && keysFree(),
        run: previous,
      }),
      registerShortcut({
        id: "reviewNew",
        available: () =>
          locationPage.name === "review" &&
          keysFree() &&
          (page === "home" || reviewingSkipped) &&
          !!reviewNew,
        run: () => reviewNew.run(),
      }),
      registerShortcut({
        id: "reviewSkipped",
        available: () =>
          locationPage.name === "review" &&
          keysFree() &&
          (page === "home" || !reviewingSkipped) &&
          !!reviewSkipped,
        run: () => reviewSkipped.run(),
      }),
      registerShortcut({ id: "skip", available: active, run: skip }),
      registerShortcut({
        id: "openTicket",
        available: active,
        run: () => button("[data-open-ticket]")?.click(),
      }),
      ...[
        ["approve", "[data-accept]"],
        ["sendBack", "[data-send-back]"],
      ].map(([id, selector]) =>
        registerShortcut({
          id,
          target: () => button(selector),
          available: () => active() && !!button(selector) && !button('[data-accept][aria-expanded="true"]'),
          detail: () => (id === "approve" ? task.title : ""),
          run: () => pressDecision(button(selector)),
        }),
      ),
    ];
    return () => stops.forEach((stop) => stop());
  });
  onMount(() => {
    destination(currentPage());
    return followPages(destination);
  });
</script>

<svelte:window onclick={intercept} />
<QueryClientProvider {client}>
  {#if addIPhone.phase !== "closed"}<AddIPhone pictureRoot="./pictures" />{/if}
  <div class="shell">
    <main class="shell-content">
      <BoardRoute
        {address}
        place={locationPage.hash}
        reviewCount={count}
        onReview={locationPage.name === "review"}
        {selectReview}
        settingsSection={locationPage.name === "settings" ? locationPage.params.section : null}
        externalPane={page === "empty" ? undefined : destinationPane}
      />
      {#snippet destinationPane(settled)}
        {#if page === "settings"}
          {#key locationPage.key}
            <div
              class="destination-pane destination-pane--settings"
              class:destination-pane--document={!(
                locationPage.params.section === "stories" && locationPage.params.detail
              ) &&
                !(locationPage.params.section === "self-improving" && locationPage.params.detail === "setup")}
            >
              {#if !wideLayout.current && locationPage.params.chosen !== "true"}
                <SettingsSectionList section={null} page />
              {:else}
                <SettingsRoute
                  {settled}
                  section={locationPage.params.section}
                  detail={locationPage.params.detail ?? null}
                />
              {/if}
            </div>
          {/key}
        {:else}
          <div class="sample" data-review-outgoing-replies>
            {#if page === "home" || page === "review"}
              <div class="review-root" data-review-root>
                <section class="review-pages" data-screen="review">
                  <ReviewDeck {deck} view={page === "home" ? "final" : task.id} final={page === "home"}>
                    {#snippet character()}
                      {#if page === "home"}<ReviewFinalSquare {avatars} {finalPage} />
                      {:else}<ReviewCount left={queue.length + 1} view={seams} />{/if}
                    {/snippet}
                    {#if page === "home"}
                      <ReviewFinalState
                        bind:element={finalPage}
                        summary={{ new: fresh.length, skipped: skipped.length }}
                        runningWorkerCount={40}
                        {reviewNew}
                        {reviewSkipped}
                        cards={[]}
                      >
                        {#snippet message()}{@render composer("the Boss")}{/snippet}
                      </ReviewFinalState>
                    {:else if card}
                      <ReviewTicketCard
                        item={{
                          review_item_type: "page",
                          parts: [{ review_item_type: "proposal" }],
                          owner_kind: "ticket",
                          owner_id: task.id,
                          conversation_id: null,
                          title: task.title,
                          recap: "",
                        }}
                        onSkip={skip}
                        onSaveTitle={async (title) => {
                          task.title = title;
                          update();
                        }}
                      >
                        <div data-deck-part={task.id}>
                          <div class="modern-review-content" data-review-card data-ticket-id={task.id}>
                            <WorkerProposalCard
                              {...card}
                              choices={task.id === "t3" ? venues : undefined}
                              bind:revisionUploads
                              bind:attachmentReadBusy
                              holdDecisions={voice.state.phase !== "idle"}
                            >
                              {#snippet revisionEditor(flashDecisions, askingForNote, note, answersTile)}
                                <div class="review-revise" data-review-revision>
                                  <DraftComposer
                                    draftKey={proposalNoteKey(task.id, task.proposal)}
                                    uploadDestination={{
                                      kind: "ticket",
                                      id: task.id,
                                      expected_conversation_id: null,
                                    }}
                                    bind:uploads={revisionUploads}
                                    bind:value={note.text}
                                    bind:intakeBusy={attachmentReadBusy}
                                    beforeAttachments={answersTile}
                                    placeholder={askingForNote ? "Add a note to send back" : "Add a note…"}
                                    inputAttributes={{ "data-review-revision-input": "" }}
                                    onsubmit={flashDecisions}
                                    {voice}
                                  />
                                </div>
                              {/snippet}
                            </WorkerProposalCard>
                          </div>
                          <HandHints kind="proposal" canGoBack={!!cardBefore} />
                        </div>
                      </ReviewTicketCard>
                    {/if}
                  </ReviewDeck>
                </section>
              </div>
            {:else}
              {#key page + task.id + manager.id}{@render body()}{/key}
            {/if}
          </div>
        {/if}{/snippet}
    </main>
  </div>
  <CommandMenu
    place={locationPage.name === "review" ? "review" : page === "settings" ? "settings" : "other"}
  />
  <ShortcutSheet />
  <HeldKeys />
  <Tooltip />
</QueryClientProvider>
{#snippet body()}
  <div class="pane">
    {#if page === "manager"}
      <div class="manager-page" use:conversationDock use:dismissOutsideConversation>
        <div class="manager-reading">
          <main class="manager-doc" data-page-scroll>
            <div class="manager-column">
              <HolderPageHeader
                owner={owner(manager)}
                name={manager.title}
                place={manager.project?.name ?? "The Boss"}
                machineId={manager.machine_id}
                recap={{ text: manager.recap, updatedAt: null, requestedAt: null }}
              >
                {#snippet title()}{manager.title}{/snippet}
              </HolderPageHeader>
              <section class="manager-workers" aria-label="Tasks">
                <PageTickets
                  principal={manager.id === "chief" ? { kind: "chief", id: "chief" } : owner(manager)}
                />
              </section>
              {#if manager.id !== "chief"}
                <div class="page-list manager-bands"><ArtifactsBand owner={owner(manager)} /></div>
              {/if}
            </div>
          </main>
        </div>
        {@render dock(manager)}
      </div>
    {:else if page === "task"}
      <section class="ticket-screen" data-screen="ticket" data-ticket-id={task.id}>
        <div class="ticket-page" use:conversationDock use:dismissOutsideConversation>
          <div class="ticket-reading">
            <main class="ticket-doc" data-page-scroll>
              <header class="ticket-head">
                <PageLine facts={[manager.title, "Coding"]} factOwner={owner(manager)}>
                  {#snippet mark()}<MachineIdentity machineId="home" locale="vps" />{/snippet}
                  {#snippet controls()}<TicketLifecycleControls
                      ticket={detail}
                      terminal={false}
                      machineId="home"
                      locale="vps"
                    />{/snippet}
                </PageLine>
                <div class="ticket-title-row">
                  <div class="ticket-title">
                    <h1 class="page-title ticket-title-text" data-page-title>
                      <InlineEdit
                        value={task.title}
                        placeholder="Untitled"
                        onSave={async (title) => {
                          task.title = title;
                          update();
                        }}
                      />
                    </h1>
                  </div>
                  <div>
                    <PageRecap
                      kind="ticket"
                      id={task.id}
                      recap={task.summary}
                      times={{ updatedAt: null, requestedAt: null }}
                      onSave={async (recap) => {
                        task.summary = recap;
                        update();
                      }}
                    />
                  </div>
                </div>
              </header>
              <div class="ticket-col">
                <div class="page-list ticket-steps">
                  {#each stages.slice(0, -1) as stage, i}
                    {@const current = task.stage === stage}
                    {@const passed = i < stages.indexOf(task.stage)}
                    <TicketStageSection
                      name={stage}
                      {lifecycle}
                      ticketStage={task.stage}
                      ticketId={task.id}
                      live={current
                        ? {
                            ...task,
                            awaiting_approval: task.group === "awaiting_approval",
                            awaiting_agent_approval: task.state === "delegated",
                            conversation_signal: { working: !card },
                            ceiling_holder: task.holder,
                          }
                        : undefined}
                      stageState={passed
                        ? "completed"
                        : current
                          ? card
                            ? "current-awaiting-approval"
                            : "current-running"
                          : "upcoming"}
                      value={passed ? (stage === "brief" ? task.title : task.summary) : null}
                      approval={passed
                        ? { principal: user, method: "approve", display_label: "You" }
                        : undefined}
                      proposalCard={current && card
                        ? { ...card, choices: task.id === "t3" ? venues : undefined }
                        : undefined}
                    >
                      {#snippet reviewer()}<StageReviewer
                          {stage}
                          stageLabel={labels[stage]}
                          {detail}
                          pending={current && !!card}
                          save={saveReviewers}
                        />{/snippet}
                      {#snippet work()}{#if task.note}<p>{task.note}</p>{/if}{/snippet}
                    </TicketStageSection>
                  {/each}
                </div>
                <div class="page-list worker-bands">
                  <ArtifactsBand owner={{ kind: "ticket", id: task.id }} />
                </div>
              </div>
            </main>
          </div>
          {@render dock(task)}
        </div>
      </section>
    {/if}
  </div>
{/snippet}
{#snippet dock(person)}
  {@const backend = backends.find((b) => b.backend_key === person.run.backendKey)}
  {@const worker = page === "task"}
  {@const chief = person.id === "chief"}
  {@const rows = messages[person.id] ?? []}
  <div class="conversation-layer" data-artifact-origin="conversation">
    <div class="conversation-column">
      <ConversationPane
        bind:conversationState
        conversationId={person.id}
        draftKey={person.id}
        title={person.title}
        roleLabel={worker ? "Worker" : chief ? "Chief" : "Manager"}
        composerPlaceholder={worker
          ? "Message Coding worker..."
          : chief
            ? "Message The Boss..."
            : "Message " + person.title + "…"}
        backendKey={person.run.backendKey}
        current={person.run}
        models={backend.available_models}
        {backends}
        effortOptions={backend.reasoning_effort_options}
        outgoingMessages={rows}
        ownSenderLabel="owner"
        running={person.state === "working"}
        onNewConversation={() => (messages[person.id] = [])}
        onSend={async (content, mode, run, context) => {
          if (run) person.run = run;
          appendMessage(person.id, content, mode, context.messageId);
          return "accepted";
        }}
      >
        {#snippet emptyState()}<EmptyConversation />{/snippet}
      </ConversationPane>
    </div>
  </div>
{/snippet}
{#snippet composer(name)}
  <ReviewReplyInput
    textKey={name}
    bind:text={draft}
    preserveHeight
    placeholder={page === "home" ? "Message the Boss…" : "Write a message"}
    label={`Message ${name}`}
    sendLabel={`Send message to ${name}`}
    onSend={send}
    uploadDestination={{ kind: "chief", id: "chief" }}
    onError={() => {}}
  />
{/snippet}
{#snippet venues()}
  <div class="opts">
    {#each houses as name, i}
      <button aria-pressed={task.house === i} onclick={() => choose(i)}>
        <img src={`./pictures/house${i + 1}.webp`} alt="" onerror={(e) => (e.currentTarget.hidden = true)} />
        <b>{name}</b><small>{["Sleeps ten, £1,240", "Sleeps eight, £1,180", "Sleeps ten, £1,690"][i]}</small>
      </button>
    {/each}
  </div>
{/snippet}

<script>
  import { onDestroy, onMount } from "svelte";
  import { Deck } from "../../src/lib/review/deckMotion";
  import { startPhoneTravel, closeSidebar } from "../../src/lib/pageMove/travel.svelte";
  import { sampleTransport } from "./transport";
  import { QueryClientProvider } from "@tanstack/svelte-query";
  import { provideNavigationApplication } from "../../src/lib/navigation/application.svelte";

  import ManagerChildren from "../../src/components/ManagerChildren.svelte";
  import ManagerHeader from "../../src/components/ManagerHeader.svelte";
  import FeltAvatar from "../../src/components/avatars/FeltAvatar.svelte";
  import CeilingPicker from "../../src/components/CeilingPicker.svelte";
  import Button from "../../src/components/Button.svelte";
  import PageLine from "../../src/components/pageHeader/PageLine.svelte";
  import { reviewFinalStatus } from "../../src/lib/review/return";
  import BoardRoute from "../../src/routes/BoardRoute.svelte";

  import { currentPage, followPages } from "../../src/lib/pageMove/window";
  import { parseShellDestination } from "../../src/lib/shellDestination";

  import { visit } from "../../src/lib/pageMove/visit";
  import { workspaceAddress } from "../../src/lib/workspaceAddress";
  import ReviewDeck from "../../src/components/ReviewDeck.svelte";

  import TicketStageSection from "../../src/components/TicketStageSection.svelte";
  import ReviewTopLine from "../../src/components/ReviewTopLine.svelte";
  import { setContext } from "svelte";
  import { REVIEW_PLACE_CONTEXT } from "../../src/lib/review/pass";
  import { stageSidebar } from "../../src/lib/stage/frame.svelte";
  const deck = new Deck();
  const empty = { selection: { kind: "none" }, openFile: null };
  let locationPage = $state.raw(parseShellDestination("#/review"));
  let address = $derived(locationPage.workspace || empty);

  let { team, client } = $props();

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
      changed: false,
      next: stage ? null : "implementation",
      holder: user,
    })),
  );
  setContext("sample-tasks", tasks);
  provideNavigationApplication(sampleTransport(team, tasks, labels));
  let page = $state("home"),
    manager = $state(team[0]),
    task = $state(tasks[3]),
    picker = $state(),
    queue = [],
    asking = $state(false),
    field,
    messages = $state({}),
    draft = $state(""),
    tab = $state("");
  const fresh = $derived(tasks.filter((t) => t.state === "new")),
    skipped = $derived(tasks.filter((t) => t.state === "skipped")),
    count = $derived(fresh.length + skipped.length);
  let status = $derived(
    fresh.length === 2
      ? ["2 to review.", "40 staff working."]
      : reviewFinalStatus({ new: fresh.length, skipped: skipped.length }),
  );
  const owner = (m) => (m.id === "chief" ? { kind: "chief" } : { kind: "manager", id: m.id });
  const mgr = (t) => team.find((m) => m.id === t.manager);
  setContext(REVIEW_PLACE_CONTEXT, {
    facts: () => (page === "home" ? ["Review"] : [manager.title]),
    owner: () => (page === "home" ? null : owner(manager)),
  });
  function go(to) {
    picker?.close();
    page = to;
    asking = false;
    tab = "";
    draft = "";
  }
  function show(m) {
    visit(workspaceAddress(owner(m)));
  }
  function next() {
    const t = queue.shift();
    if (t) {
      task = t;
      manager = mgr(t);
      go("review");
    } else go("home");
  }
  function begin(rows) {
    queue = [...rows].reverse();
    if (locationPage.name !== "review") {
      visit("#/review");
      return;
    }
    next();
  }
  function finish(choice) {
    if (choice === "return" && !task.note.trim() && !task.changed) {
      asking = true;
      field.focus();
      return;
    }
    if (choice === "skip") {
      task.state = "skipped";
    } else {
      task.state = "working";
      task.group = "agent";
      if (choice !== "return") {
        task.next = choice.ceiling;
        task.holder = choice.holder;
        task.stage = "implementation";
      }
      window.dispatchEvent(new Event("sample-update"));
    }
    next();
  }
  function answer(e) {
    if (picker.expanded) picker.close();
    else picker.openApproval(e.currentTarget, null);
  }
  function send() {
    if (!draft.trim()) return;
    if (page === "home") manager = team[0];
    messages[manager.id] = [...(messages[manager.id] || []), draft.trim()];
    draft = "";
    show(manager);
  }
  function destination(route) {
    locationPage = route;
    const dest = route.workspace?.selection;
    if (dest?.kind === "ticket") {
      task = tasks.find((t) => t.id === dest.id);
      manager = mgr(task);
      go("task");
    } else if (dest?.kind === "manager" || dest?.kind === "chief") {
      manager = team.find((m) => m.id === dest.id) || team[0];
      go("manager");
    } else if (route.name === "review") {
      if (queue.length) next();
      else go("home");
    } else {
      go("settings");
      tab = route.params.section || "";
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
    destination(currentPage());
    return followPages(destination);
  });
</script>

<svelte:window onclick={intercept} />
<QueryClientProvider {client}>
  <div class="shell">
    <main class="shell-content">
      <BoardRoute
        {address}
        place={locationPage.hash}
        reviewCount={count}
        onReview={locationPage.name === "review"}
        {selectReview}
        settingsSection={locationPage.name === "settings" ? locationPage.params.section : null}
      >
        {#snippet externalPane(settled)}
          <div class="sample" data-review-outgoing-replies>
            {#if page === "home" || page === "review"}
              <div class="review-root" data-review-root>
                <section class="review-pages" data-screen="review">
                  <ReviewDeck {deck} view={page === "home" ? "final" : task.id} final={page === "home"}>
                    {#snippet character()}{/snippet}
                    {@render body()}
                  </ReviewDeck>
                </section>
              </div>
            {:else}
              {#key page + task.id + manager.id}{@render body()}{/key}
            {/if}
          </div>
        {/snippet}
      </BoardRoute>
    </main>
  </div>
</QueryClientProvider>
{#snippet body()}
  <div class="pane" data-review-outgoing-replies>
    {#if page === "home"}
      <div class="line">
        <span>Review</span><Button variant="ghost" onclick={() => show(team[0])}>Open the Boss</Button>
      </div>
      <img class="art" src="./pictures/review-art.webp" alt="" />
      <div class="ready">
        <b>{status[0]}</b><span>{status[1]}</span>
        <div class="returns">
          {#if fresh.length}<Button variant="primary" onclick={() => begin(fresh)}>
              Review new
            </Button>{/if}{#if skipped.length}<Button onclick={() => begin(skipped)}>
              Review skipped
            </Button>{/if}
        </div>
      </div>
      {#if fresh.length !== 2}<div class="working">40 staff working</div>{/if}
      {@render composer("Message the Boss…")}
    {:else if page === "manager"}
      <div class="manager-page">
        <main class="manager-doc">
          <div class="manager-column">
            <ManagerHeader>
              {#snippet title()}{manager.title}{/snippet}
              {#snippet avatar()}<FeltAvatar owner={owner(manager)} size={44} role="still" />{/snippet}
              {#snippet line()}<PageLine facts={manager.id === "chief" ? ["The Boss"] : []}>
                  {#snippet controls()}<Button variant="ghost" onclick={selectReview}>
                      Review
                    </Button>{/snippet}
                </PageLine>{/snippet}
              <p class="manager-workspace-recap">{manager.recap}</p>
            </ManagerHeader>
            {#if manager.id === "chief"}{#each team.slice(1) as m}<button class="row" onclick={() => show(m)}>
                  <FeltAvatar owner={owner(m)} size={32} role="still" />{m.title}
                </button>{/each}
            {:else}<ManagerChildren principal={owner(manager)} />{/if}
            {#each messages[manager.id] || [] as msg}<p class="sent">{msg}</p>{/each}
          </div>
        </main>
        {@render composer("Message " + manager.title + "…")}
      </div>
    {:else if page === "review" || page === "task"}
      <div class="rv">
        {#if page === "review"}
          <ReviewTopLine
            card={{
              item: {
                review_item_type: "page",
                owner_kind: "ticket",
                owner_id: task.id,
                conversation_id: null,
                title: task.title,
              },
              onSkip: () => finish("skip"),
              skipDisabled: false,
            }}
          />
        {:else}
          <PageLine facts={[manager.title]} factOwner={owner(manager)}>
            {#snippet controls()}<Button variant="ghost" onclick={selectReview}>Review</Button>{/snippet}
          </PageLine>
        {/if}
        <h1>{task.title}</h1>
        {#if page === "task"}
          <p>{task.summary}</p>
          <div class="page-list ticket-steps">
            {#each stages.slice(0, -1) as stage, i}
              <TicketStageSection
                name={stage}
                {lifecycle}
                ticketStage={task.stage}
                ticketId={task.id}
                stageState={i < stages.indexOf(task.stage)
                  ? "completed"
                  : task.stage === stage
                    ? task.group === "agent"
                      ? "current-running"
                      : "current-awaiting-approval"
                    : "upcoming"}
                value={i > stages.indexOf(task.stage)
                  ? "Not started"
                  : stage === "brief"
                    ? task.title
                    : task.summary}
              >
                {#snippet reviewer()}<small>
                    {task.stage === stage && task.group === "awaiting_approval"
                      ? "Your review"
                      : task.next === stage
                        ? task.holder.kind === "owner"
                          ? "Your review"
                          : task.holder.kind === "manager"
                            ? "Manager review"
                            : "Agent review"
                        : ""}
                  </small>{/snippet}
                {#snippet work()}<div class="inset">
                    {task.summary}{#if task.group === "awaiting_approval"}
                      <Button onclick={() => begin([task])}>Review</Button>{/if}
                  </div>{/snippet}
              </TicketStageSection>
            {/each}
          </div>
          {#if task.note}<p class="inset">{task.note}</p>{/if}
        {:else}
          <div class="card">
            <div class="meta">{labels[task.stage]}<span>Your review</span></div>
            <p>{task.summary}</p>
            {#if task.id === "t3"}
              <div class="opts">
                {#each ["Whitstable", "Rye", "Deal"] as name, i}
                  <button
                    aria-pressed={task.house === i}
                    onclick={() => {
                      task.house = i;
                      task.changed = true;
                      asking = false;
                    }}
                  >
                    <img src={`./pictures/house${i + 1}.webp`} alt="" /><b>{name}</b><small>
                      {["Sleeps ten, £1,240", "Sleeps eight, £1,180", "Sleeps ten, £1,690"][i]}
                    </small>
                  </button>
                {/each}
              </div>
            {/if}
            <div class="cmp">
              <textarea
                bind:this={field}
                bind:value={task.note}
                rows="1"
                placeholder={asking ? "Add a note to send back" : "Add a note…"}
                oninput={() => (asking = false)}></textarea>
            </div>
            <div class="actions">
              <Button data-send-back onclick={() => finish("return")}>
                <svg viewBox="0 0 16 16"><path d="M6 9.5 2.5 6 6 2.5M2.5 6h7a3.5 3.5 0 0 1 0 7H8" /></svg>Send
                back
              </Button>
              <Button data-accept aria-haspopup="listbox" aria-expanded={picker?.expanded} onclick={answer}>
                <svg viewBox="0 0 16 16"><path d="M3 8.5l3.2 3.2L13 5" /></svg>Approve
              </Button>
            </div>
            <CeilingPicker
              externalTrigger
              newStage={task.stage}
              {lifecycle}
              ceiling={task.stage}
              holder={user}
              {manager}
              pendingStage={task.stage}
              reviewers={{ implementation: user, consequences: user }}
              agent="codex//"
              approvalCeiling="implementation"
              bind:controller={picker}
              holderLabel={(v) => (v?.kind === "manager" ? "Manager" : v?.kind === "agent" ? "Codex" : "You")}
              onComplete={finish}
            />
          </div>
        {/if}
      </div>
    {:else}
      <div class="rv">
        <div class="top"><Button variant="ghost" onclick={selectReview}>Review</Button></div>
        <h1>Settings</h1>
        {#each ["Appearance", "Computers", "Schedules", "Connections"] as name}<button
            class="row"
            onclick={() => (tab = tab === name ? "" : name)}
          >
            {name}
          </button>{#if tab === name}<div class="inset">
              {#if name === "Appearance"}<label>
                  <input
                    type="checkbox"
                    checked={stageSidebar.hidden}
                    onchange={() => (stageSidebar.hidden = !stageSidebar.hidden)}
                  /> Hide sidebar
                </label>{:else}{{
                  Computers: "Cloud · My laptop · Server",
                  Schedules: "Sort new emails · Daily at 07:30",
                  Connections: "Gmail · Calendar · GitHub",
                }[name]}{/if}
            </div>{/if}{/each}
      </div>
    {/if}
  </div>
{/snippet}
{#snippet composer(placeholder)}
  <form
    class="say"
    onsubmit={(e) => {
      e.preventDefault();
      send();
    }}
  >
    <input {placeholder} bind:value={draft} /><button aria-label="Send" disabled={!draft.trim()}>
      <svg
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        stroke-width="1.6"
        stroke-linecap="round"
        stroke-linejoin="round"
      >
        <path d="M12 18.5v-13M6 11.5l6-6 6 6" />
      </svg>
    </button>
  </form>
{/snippet}

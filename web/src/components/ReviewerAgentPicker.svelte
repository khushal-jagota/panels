<script lang="ts">
  /** The agent that reviews: one line with its model, which opens into the model picker in its own
   *  place. A click on a model counts at once and keeps the reasoning. */
  import { createQuery } from "@tanstack/svelte-query";
  import { onMount, tick, untrack } from "svelte";
  import { agentReviewer, agentReviewerChoice, agentReviewerName } from "../lib/ceilingHolder";
  import { effortOptionsFor } from "../lib/conversation/composer";
  import { driverFor, nonWorkerBackends } from "../lib/drivers/presentation";
  import { resolveModelPicker } from "../lib/conversation/modelPicker";
  import { accountCards, chosenAccountId } from "../lib/conversation/accountCards";
  import { accountName } from "../lib/agentAccounts";
  import type { BackendSnapshot } from "../lib/conversation/wire";
  import { shownReadError } from "../lib/connectionSign";
  import { errorMessage } from "../lib/ui";
  import { fold } from "../lib/motion/fold";
  import { isMoving, move } from "../lib/motion/engine";
  import { queries } from "../lib/queryCatalogue";
  import { queryClient } from "../lib/queryClient";
  import { refreshUsageAccounts } from "../lib/usage/usageAccounts";
  import AgentMark from "./AgentMark.svelte";
  import RefreshIcon from "./RefreshIcon.svelte";
  import RollingName from "./RollingName.svelte";
  import RollingPart from "./RollingPart.svelte";

  let { value, read = queries.backends, disabled = false, onchoose }: {
    value: string;
    read?: (refresh?: boolean) => ReturnType<typeof queries.backends>;
    disabled?: boolean;
    onchoose: (value: string) => void;
  } = $props();

  const catalogue = createQuery(() => read(), () => queryClient);
  const drivers = createQuery(() => queries.drivers(), () => queryClient);
  const accounts = createQuery(() => queries.agentAccounts(), () => queryClient);
  const backends = $derived<readonly BackendSnapshot[]>(nonWorkerBackends(catalogue.data ?? [], drivers.data?.drivers));
  const choice = $derived(agentReviewerChoice(value)!);
  const workerOnly = $derived(driverFor(choice.backend_key, drivers.data?.drivers)?.worker_only);
  export function canReview() { return !!drivers.data && !workerOnly; }
  const name = $derived(workerOnly ? "Choose another program" : agentReviewerName(value));
  const cards = $derived(accountCards(backends));
  const chosenRow = $derived(chosenAccountId(backends, choice.backend_key, choice.account_id));

  let open = $state(false);
  let showing = $state<"models" | "efforts">("models");
  /** The row whose models show. Null: the chosen one. */
  let browsed = $state<string | null>(null);
  let allProviders = $state(false);
  let refreshing = $state(false);
  let problem = $state<string | null>(null);

  const provider = $derived(browsed ?? chosenRow);
  const program = $derived(browsed === null ? choice.backend_key : cards.find((card) => card.account_id === browsed)?.backend_key ?? browsed);
  const view = $derived(resolveModelPicker({
    backendKey: program, accountId: provider, removedAccounts: accounts.data?.removed_accounts, drivers: drivers.data?.drivers, backends,
    model: program === choice.backend_key ? choice.model : null,
    reasoningEffort: program === choice.backend_key ? choice.reasoning_effort : null,
    ...(program === choice.backend_key ? {} : { defaultModel: "" })
  }));
  const account = $derived(cards.find((card) => card.account_id === chosenRow)?.account_name
    ?? (choice.account_id && !cards.some((card) => card.account_id === chosenRow) ? accountName(accounts.data, choice.account_id) : null));
  const effortsOf = (row: string, model: string) => {
    const snapshot = cards.find((card) => card.account_id === row) ?? backends.find((card) => card.backend_key === choice.backend_key);
    return effortOptionsFor(snapshot?.available_models ?? [], model, snapshot?.reasoning_effort_options ?? []);
  };
  const efforts = $derived(effortsOf(chosenRow, choice.model));
  const words = (effort: string) => effort.charAt(0).toUpperCase() + effort.slice(1);
  const reasoning = $derived(choice.reasoning_effort
    ? words(efforts.find((effort) => effort.value === choice.reasoning_effort)?.name ?? choice.reasoning_effort) : "");
  const used = $derived(new Set(backends.filter((card) => card.used_in_conversation).map((card) => card.backend_key)));
  const providers = $derived(allProviders || !used.size ? view.backends
    : view.backends.filter((row) => used.has(row.program) || row.program === choice.backend_key));
  const rows = $derived(showing === "models"
    ? view.models.map((row) => ({ ...row, chosen: program === choice.backend_key && row.value === view.modelValue }))
    : efforts.map((row) => ({ value: row.value, name: words(row.name), chosen: row.value === choice.reasoning_effort })));
  const readProblem = $derived(shownReadError(catalogue.error, catalogue.data !== undefined));
  const foot = $derived(problem ?? (readProblem ? errorMessage(readProblem) : null)
    ?? (showing === "models" && !rows.length ? (catalogue.isPending ? "Loading models…" : view.emptyReason) : null));

  let line = $state<HTMLButtonElement>();
  let box = $state<HTMLElement>();
  let rail = $state<HTMLElement>();
  let thumb = $state<HTMLElement>();
  let right = $state<HTMLElement>();

  const activeRow = () => rail?.querySelector<HTMLElement>('[aria-pressed="true"]') ?? null;
  /** The card keeps the height of its taller side, up to the height that CSS allows, and the mark goes to the row that shows. */
  function settle(before: number | null): void {
    if (!box || !rail || !right) return;
    const content = Math.max(rail.scrollHeight, right.offsetHeight);
    box.style.height = `${content}px`;
    const to = Math.min(content, parseFloat(getComputedStyle(box).maxHeight));
    if (before !== null && Math.abs(before - to) > .5) move(box, { height: to }, "move", { from: isMoving(box) ? undefined : { height: before } });
    const row = activeRow();
    if (!row || !thumb) return;
    thumb.style.height = `${row.offsetHeight}px`;
    const y = row.getBoundingClientRect().top - rail.getBoundingClientRect().top + rail.scrollTop;
    move(thumb, { y }, "move", { from: before === null ? { y } : undefined, hold: true });
  }
  async function change(act: () => void): Promise<void> {
    const before = box?.getBoundingClientRect().height ?? null;
    act();
    await tick();
    settle(before);
  }
  onMount(() => settle(null));
  // The models can come after the picker opened.
  $effect(() => {
    void [rows.length, providers.length, foot];
    untrack(() => settle(open ? box?.getBoundingClientRect().height ?? null : null));
  });

  function toggle(): void {
    if (disabled) return;
    // The window was not on the screen yet when this mounted, so nothing had a height then.
    if (!open) settle(null);
    open = !open;
  }
  export function close(): boolean {
    if (!open) return false;
    open = false;
    line?.focus({ preventScroll: true });
    return true;
  }
  /** Closed out of sight, it starts again with the provider that is chosen. */
  export function reset(): void {
    open = false;
    allProviders = false;
    problem = null;
    void change(() => { showing = "models"; browsed = null; }).then(() => settle(null));
  }

  function showProvider(key: string): void {
    // Another account of the same program keeps the model and the reasoning, so it counts at once.
    const card = cards.find((candidate) => candidate.account_id === key);
    if (key !== chosenRow && card?.backend_key === choice.backend_key) onchoose(agentReviewer({ ...choice, account_id: key }).id);
    void change(() => { problem = null; browsed = key === chosenRow || card?.backend_key === choice.backend_key ? null : key; showing = "models"; });
  }
  function choose(row: string): void {
    if (disabled) return;
    if (showing === "efforts") {
      onchoose(agentReviewer({ ...choice, reasoning_effort: row }).id);
      close();
      return;
    }
    const offered = effortsOf(provider, row).map((effort) => effort.value);
    const usual = cards.find((card) => card.account_id === provider)?.default_reasoning_effort ?? null;
    const reasoning_effort = [choice.reasoning_effort, usual, offered[0] ?? null].find((effort) => effort && offered.includes(effort)) ?? null;
    const account_id = browsed === null ? choice.account_id : cards.find((card) => card.account_id === browsed)?.account_name ? browsed : undefined;
    onchoose(agentReviewer({ backend_key: program, account_id, model: row, reasoning_effort }).id);
    if (offered.length) void change(() => { showing = "efforts"; });
    else close();
  }
  async function refresh(): Promise<void> {
    if (refreshing) return;
    refreshing = true;
    problem = null;
    try {
      await refreshUsageAccounts();
      await queryClient.fetchQuery({ ...read(true), staleTime: 0 });
    } catch (error) { problem = errorMessage(error); }
    finally { refreshing = false; }
  }
  /** The arrow keys go through the rows of one side, and across to the other side. */
  function onkeydown(event: KeyboardEvent): void {
    const from = (event.target as HTMLElement).closest<HTMLElement>(".row");
    if (!from || event.altKey || event.ctrlKey || event.metaKey) return;
    const inRail = rail!.contains(from), side = inRail ? rail! : right!;
    const list = [...side.querySelectorAll<HTMLElement>(".row:not(:disabled)")];
    const next = event.key === "ArrowDown" ? list[list.indexOf(from) + 1] : event.key === "ArrowUp" ? list[list.indexOf(from) - 1]
      : event.key === "ArrowRight" && inRail ? right!.querySelector<HTMLElement>('[aria-pressed="true"], .row')
      : event.key === "ArrowLeft" && !inRail ? activeRow() : undefined;
    if (!["ArrowDown", "ArrowUp", "ArrowLeft", "ArrowRight"].includes(event.key)) return;
    event.preventDefault();
    next?.focus();
  }
</script>

{#snippet mark(backend: string)}<AgentMark {backend} />{/snippet}

<div class="well" data-reviewer-agent={value}>
  <button type="button" class="line" bind:this={line} aria-expanded={open} aria-label={`Model: ${name}${reasoning ? `, ${reasoning}` : ""}${account ? `, ${account}` : ""}`} {disabled} onclick={toggle} data-reviewer-agent-line>
    <span class="said" aria-hidden="true">
      {#if !workerOnly}<span class="provider"><RollingPart value={choice.backend_key} part={mark} /></span>{/if}
      <span class="name"><RollingName {name} /></span>
      {#if !workerOnly && reasoning}<span class="effort"><span>{" "}</span><RollingPart value={reasoning} /></span>{/if}
      {#if !workerOnly && account}<span class="account">{account}</span>{/if}
    </span>
    <svg class="chevron" viewBox="0 0 16 16" aria-hidden="true"><path d="m4 6 4 4 4-4" /></svg>
  </button>
  <div class="fold" inert={!open} use:fold={{ open, follows: false, onclosed: reset }}>
    <div>
      <!-- svelte-ignore a11y_no_static_element_interactions -->
      <div class="box" bind:this={box} {onkeydown}>
        <div class="rail" bind:this={rail} role="group" aria-label="Provider and reasoning">
          <span class="thumb" bind:this={thumb}></span>
          {#each providers as row (row.key)}
            <button type="button" class="row" class:held={row.key === chosenRow} aria-pressed={showing === "models" && row.key === provider}
              disabled={disabled || !!row.reason} title={row.reason ?? undefined} data-reviewer-provider={row.key} onclick={() => showProvider(row.key)}><AgentMark backend={row.program} /><span class="words" title={row.name.includes("@") ? row.name : undefined}>{row.name}{#if row.email}<small title={row.email}>{row.email}</small>{/if}{#if row.detail}<small>{row.detail}</small>{/if}</span></button>
          {/each}
          {#if providers.length < view.backends.length}
            <button type="button" class="row" onclick={() => void change(() => { allProviders = true; })}>Show all providers</button>
          {/if}
          <div class="tools">
            <button type="button" class="row" aria-busy={refreshing} onclick={() => void refresh()}><span class="tool"><RefreshIcon spinning={refreshing} size={14} /></span>Refresh</button>
            {#if efforts.length}
              <button type="button" class="row" aria-pressed={showing === "efforts"} data-reviewer-reasoning onclick={() => void change(() => { problem = null; browsed = null; showing = "efforts"; })}><span class="tool"><svg class="bars" viewBox="0 0 24 24" aria-hidden="true"><path d="M3.5 14h3.4v6.5H3.5Zm6.8-4h3.4v10.5h-3.4Zm6.8-6.5h3.4v17h-3.4Z" /></svg></span>Reasoning</button>
            {/if}
          </div>
        </div>
        <div class="side">
          <div class="view" bind:this={right} role="group" aria-label={showing === "models" ? "Models" : "Reasoning"}>
            {#each rows as row (`${showing}:${provider}:${row.value}`)}
              <button type="button" class="row" class:held={row.chosen} aria-pressed={row.chosen} {disabled} data-reviewer-choice={row.value} onclick={() => choose(row.value)}><span class="words">{row.name}</span>{#if row.chosen}<svg class="tick" viewBox="0 0 16 16" aria-hidden="true"><path d="m3.5 8.5 3 3 6-7" /></svg>{/if}</button>
            {/each}
            {#if foot}<p class="foot" role="status">{foot}</p>{/if}
          </div>
        </div>
      </div>
    </div>
  </div>
</div>

<style>
  .well { border-radius:var(--radius-lg); background:var(--cv-well); overflow:clip; }
  button { box-sizing:border-box; margin:0; border:0; background:none; color:inherit; font:inherit; text-align:left; cursor:pointer; }
  button:focus-visible { outline:var(--focus-width) solid var(--focus-ring); outline-offset:-2px; }
  .line { position:relative; display:flex; align-items:center; width:100%; height:46px; padding:0 14px 0 13px; overflow:clip; border-radius:var(--radius-lg); color:var(--tone-strong); font-size:var(--type-row); transition:background-color var(--timing-state-duration) var(--timing-ease); }
  .said { display:flex; align-items:center; min-width:0; line-height:20px; white-space:pre; }
  .provider { display:flex; width:26px; }
  .provider :global(.part) { display:flex; }
  .name :global(.part), .effort :global(.part) { vertical-align:top; }
  .effort { color:var(--tone-secondary); }
  .chevron { flex:none; width:16px; height:16px; margin-left:auto; fill:none; stroke:var(--tone-secondary); stroke-width:1.5; stroke-linecap:round; stroke-linejoin:round; transition:transform var(--timing-move-duration) var(--timing-ease); }
  [aria-expanded="true"] .chevron { transform:rotate(180deg); }
  .fold { overflow:clip; }
  .box { position:relative; display:grid; grid-template:minmax(0, 1fr) / 158px minmax(0, 1fr); box-sizing:content-box; max-height:min(238px, max(110px, var(--reviewer-list-room, 238px))); overflow:clip; border-top:1px solid var(--popover-line); }
  .box::after { content:""; position:absolute; top:0; bottom:0; left:158px; width:1px; background:var(--popover-line); }
  .rail { position:relative; align-self:start; box-sizing:border-box; max-height:100%; padding:3px; overflow:hidden auto; scrollbar-width:none; }
  .thumb { position:absolute; top:0; left:3px; right:3px; height:36px; border-radius:9px; background:var(--popover-choice-fill); box-shadow:var(--popover-choice-shadow); }
  .row { position:relative; display:flex; align-items:center; gap:9px; width:100%; min-height:36px; padding:0 10px; border-radius:9px; color:var(--tone-secondary); font-size:var(--type-row); white-space:nowrap; transition:color var(--timing-state-duration) var(--timing-ease); }
  .row:is(:hover:not(:disabled), .held, [aria-pressed="true"]) { color:var(--tone-strong); }
  .row:disabled { cursor:default; opacity:.45; }
  .row:has(small) { padding-block:6px; }
  .words small { display:block; overflow:hidden; text-overflow:ellipsis; color:var(--tone-tertiary); font-size:var(--type-small); line-height:1.3; }
  .account { min-width:0; margin-left:.6em; overflow:hidden; text-overflow:ellipsis; color:var(--tone-tertiary); }
  .words { min-width:0; overflow:hidden; text-overflow:ellipsis; }
  .tools { position:relative; margin-top:7px; }
  .tools::before { content:""; position:absolute; top:-4px; left:7px; right:7px; height:1px; background:var(--popover-line); }
  .tool { display:grid; flex:none; width:16px; height:16px; place-items:center; }
  .bars { width:16px; height:16px; fill:currentColor; }
  .side { position:relative; overflow:hidden auto; scrollbar-width:none; }
  .view { box-sizing:border-box; padding:3px 3px 3px 4px; }
  .view .row { white-space:normal; }
  .tick { flex:none; width:16px; height:16px; margin-left:auto; fill:none; stroke:currentColor; stroke-width:1.6; stroke-linecap:round; stroke-linejoin:round; }
  .foot { margin:0; padding:var(--space-2) 10px; color:var(--tone-tertiary); font-size:var(--type-small); line-height:18px; }
  @media (pointer:coarse) { .row { min-height:40px; } }
  @media (max-width:360px) { .box { grid-template-columns:140px minmax(0, 1fr); } .box::after { left:140px; } }
  @media (prefers-reduced-motion:reduce) { .chevron { transition:none; } }
</style>

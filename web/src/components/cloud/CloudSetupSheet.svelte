<script lang="ts">
  import { createQuery } from "@tanstack/svelte-query";
  import { tick } from "svelte";
  import { CLOUD_SETUP_EVENT, type CloudSetupRequest } from "../../lib/cloud/setup";
  import { knownEmail, setupSteps, type SetupStep } from "../../lib/cloud/setupSteps";
  import { move, release } from "../../lib/motion/engine";
  import { closeDialog, dialogClosing, openDialog } from "../../lib/motion/presence";
  import { queries } from "../../lib/queryCatalogue";
  import { errorMessage } from "../../lib/ui";
  import Button from "../Button.svelte";
  import RowSkeletons from "../connections/RowSkeletons.svelte";
  import ServiceIcon from "../connections/ServiceIcon.svelte";
  import MachineSymbol from "../machines/MachineSymbol.svelte";
  import CloudAddressStep from "./CloudAddressStep.svelte";
  import CloudCodeStep from "./CloudCodeStep.svelte";

  /* The one sheet that sets up the cloud, or signs one of its accounts in again. It opens on CLOUD_SETUP_EVENT. */
  const heading = $props.id();
  let dialog: HTMLDialogElement;
  let body: HTMLElement;
  let request = $state.raw<CloudSetupRequest | null>(null);
  /** The steps that ended in this opening. The facts of the home can come a moment later. */
  let ended = $state.raw<readonly string[]>([]);
  /** A step keeps its place until the sheet closes, and `again` asks for a sign-in that can still work. */
  let first = $state.raw<readonly SetupStep[] | null>(null);
  const accounts = createQuery(() => ({ ...queries.connections(), enabled: request !== null }));
  const signIns = createQuery(() => ({ ...queries.agentSignIns(), enabled: request !== null }));
  const facts = $derived(accounts.data && signIns.data ? { accounts: accounts.data.accounts, signIns: signIns.data.sign_ins } : null);
  const steps = $derived.by(() => {
    if (!request || !facts || !first) return null;
    const now = setupSteps(request.agent, facts);
    return first.filter(({ key }) => request!.again === undefined || key === request!.again).map(before => {
      const step = now.find(({ key }) => key === before.key) ?? before;
      return { ...step, done: ended.includes(step.key) || (step.done && !(request!.again && before.done)) };
    });
  });
  const stepsNow = () => request && facts ? setupSteps(request.agent, facts) : null;
  $effect(() => { if (request && facts && !first) void change(() => { first = stepsNow(); }); });
  const openStep = $derived(steps?.find(({ done }) => !done) ?? null);
  const finished = $derived(steps !== null && openStep === null);
  const again = $derived(request?.again === undefined ? null : steps?.[0] ?? null);
  const title = $derived(again ? (finished ? `${again.name} works again` : `Sign in to ${again.name} again`) : finished ? "The cloud is ready" : "Set up the cloud");
  const line = $derived(again ? (finished ? "The task goes on now." : "For your cloud computers")
    : !finished ? "Once, for all your tasks and Managers" : request?.waiting ? `“${request.waiting}” starts now.` : "You do not do this again.");

  /** Changes what the sheet shows. Its height moves from the old size to the new one. */
  async function change(next: () => void): Promise<void> {
    const from = body.offsetHeight;
    next();
    await tick();
    if (!dialog.open) return;
    release(body);
    const to = body.offsetHeight;
    if (Math.abs(to - from) > 1) void move(body, { height: to }, "move", { from: { height: from } }).finished.then(() => release(body));
    focusFirst();
  }
  /** A field on a phone would bring up the keyboard over the sheet. */
  function focusFirst(): void {
    const field = body.querySelector<HTMLElement>("input");
    const target = field ?? body.querySelector<HTMLElement>(".wide:not(:disabled)") ?? dialog;
    (field && matchMedia("(max-width:720px)").matches ? dialog : target).focus({ preventScroll: true });
  }
  function open(next: CloudSetupRequest): void {
    request = next;
    ended = [];
    first = stepsNow();
    openDialog(dialog);
    void tick().then(focusFirst);
  }
  function close(): void {
    const { ready } = request ?? {};
    const isReady = finished;
    void closeDialog(dialog);
    if (isReady) ready?.();
  }
  $effect(() => {
    const listener = (event: Event) => open((event as CustomEvent<CloudSetupRequest>).detail);
    window.addEventListener(CLOUD_SETUP_EVENT, listener);
    return () => window.removeEventListener(CLOUD_SETUP_EVENT, listener);
  });
  // The home can finish a step by itself, for example when the browser of the person runs on it.
  let shown: string | null = null;
  $effect(() => {
    const now = `${openStep?.key ?? ""}/${finished}`;
    if (shown !== null && shown !== now && dialog.open) void tick().then(focusFirst);
    shown = now;
  });
  function escape(event: KeyboardEvent): void {
    if (event.key !== "Escape" || !dialog.open || event.defaultPrevented) return;
    event.preventDefault();
    if (!dialogClosing(dialog)) close();
  }
</script>

<svelte:window onkeydown={escape} />

{#snippet signIn(step: SetupStep)}
  {@const done = () => void change(() => { ended = [...ended, step.key]; })}
  {#key step.key}
    {#if step.kind === "code"}<CloudCodeStep {step} email={facts ? knownEmail(facts) : ""} {change} ondone={done} />
    {:else}<CloudAddressStep {step} {change} ondone={done} />{/if}
  {/key}
{/snippet}

<!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_noninteractive_element_interactions -->
<dialog bind:this={dialog} class="cloud-sheet" aria-labelledby={heading} tabindex="-1" data-cloud-setup={finished ? "ready" : openStep?.key ?? "reading"}
  oncancel={event => { event.preventDefault(); close(); }} onclose={() => { if (!dialog.open) { request = null; first = null; } }}
  onclick={event => { if (event.target === dialog) close(); }}>
  <div class="body" bind:this={body}>
    {#if request}
      <button type="button" class="close disclosure-row" aria-label="Close" onclick={close}><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18" /></svg></button>
      <div class="hero">
        <span class="plate">{#if again}<span class="again"><ServiceIcon service={again.icon} name={again.name} size={36} /></span>{:else}<MachineSymbol icon="cloud" />{/if}</span>
        <h2 id={heading}>{title}</h2>
        <span>{line}</span>
      </div>
      {#if steps === null}
        {@const problem = accounts.error ?? signIns.error}
        {#if problem}
          <p class="error" role="alert">{errorMessage(problem)}</p>
          <Button class="wide" onclick={() => { void accounts.refetch(); void signIns.refetch(); }}>Try again</Button>
        {:else}<RowSkeletons rows={3} label="Loading…" />{/if}
      {:else if again}
        {#if openStep}<div class="step">{@render signIn(openStep)}</div>{/if}
      {:else}
        <ol class:open={openStep !== null}>
          {#each steps as step (step.key)}
            {@const now = step === openStep}
            <li class:now class:done={step.done} aria-current={now ? "step" : undefined}>
              <div class="row">
                <span class="mark"><ServiceIcon service={step.icon} name={step.name} size={20} /></span>
                <span class="name">{step.name}</span>
                <span class="about">{step.done ? step.account ?? "" : step.does}</span>
                {#if step.done}<svg class="tick" viewBox="0 0 24 24" role="img" aria-label="Done"><path d="M5 12.5l4.5 4.5L19 7.5" /></svg>{/if}
              </div>
              {#if now}<div class="step arrives">{@render signIn(step)}</div>{/if}
            </li>
          {/each}
        </ol>
      {/if}
      {#if finished}<Button variant="primary" class="wide" onclick={close}>Done</Button>{/if}
    {/if}
  </div>
</dialog>

<style>
  .cloud-sheet { width:420px; max-width:calc(100% - 2 * var(--space-4)); max-height:calc(100% - 2 * var(--space-4)); margin:auto; padding:0; overflow-x:clip; overflow-y:auto; border:0; border-radius:16px; background:var(--surface-rail); color:var(--tone-primary); box-shadow:0 0 0 1px var(--border-raised), var(--shadow-float); }
  .cloud-sheet:focus { outline:0; }
  .cloud-sheet::backdrop { background:var(--scrim); }
  .body { position:relative; box-sizing:border-box; padding:var(--space-5); overflow:clip; }
  .close { position:absolute; z-index:1; top:12px; right:12px; display:grid; place-items:center; width:28px; height:28px; padding:0; border:0; border-radius:var(--radius-md); background:none; color:var(--tone-tertiary); cursor:pointer; }
  svg { width:14px; height:14px; fill:none; stroke:currentColor; stroke-width:1.8; stroke-linecap:round; }
  .hero { display:flex; flex-direction:column; align-items:center; gap:var(--space-1); margin-bottom:20px; text-align:center; font-size:var(--type-row); color:var(--tone-tertiary); overflow-wrap:anywhere; }
  .plate { display:grid; place-items:center; width:56px; height:56px; margin-bottom:10px; border-radius:14px; background:var(--surface-input); color:var(--tone-primary); }
  .plate :global(svg) { width:30px; height:30px; }
  .again { overflow:hidden; border-radius:8px; }
  h2 { margin:0; font-size:17px; line-height:24px; font-weight:600; color:var(--tone-strong); }
  ol { display:grid; grid-template-columns:minmax(0, 1fr); margin:0 0 var(--space-4); padding:0; list-style:none; }
  ol.open { margin-bottom:0; }
  li { border-top:1px solid var(--border-color); }
  li:last-child { border-bottom:1px solid var(--border-color); }
  ol.open > li:last-child { border-bottom:0; }
  .row { display:flex; align-items:center; gap:var(--space-3); min-height:46px; font-size:var(--type-body); color:var(--tone-tertiary); }
  .now > .row, .done > .row { color:var(--tone-primary); }
  .mark { flex:none; overflow:hidden; border-radius:5px; opacity:.45; }
  .now .mark, .done .mark { opacity:1; }
  .name { flex:1; min-width:0; }
  .now .name { font-weight:500; color:var(--tone-strong); }
  .about { min-width:0; max-width:62%; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; font-size:var(--type-small); color:var(--tone-tertiary); }
  .tick { flex:none; width:16px; height:16px; stroke:var(--accent-done); stroke-width:2; stroke-linejoin:round; }
  li .step { padding-bottom:var(--space-4); }
  li:last-child .step { padding-bottom:0; }
  .arrives { animation:arrives var(--motion-base) var(--motion-ease); }
  @keyframes arrives { from { opacity:0; transform:translateY(-4px); } }
  /* What the two kinds of step share. */
  .body :global(.wide) { width:100%; justify-content:center; min-height:36px; }
  .body :global(p) { margin:0 0 var(--space-3); font-size:var(--type-row); line-height:1.5; color:var(--tone-secondary); text-align:center; }
  .body :global(p.error) { color:var(--accent-error); overflow-wrap:anywhere; }
  .step :global(form) { display:grid; grid-template-columns:minmax(0, 1fr); gap:var(--space-3); }
  .step :global(small) { display:block; margin-top:var(--space-3); font-size:var(--type-small); line-height:1.45; color:var(--tone-tertiary); text-align:center; }
  .step :global(small a), .step :global(small a:hover) { color:var(--tone-primary); text-decoration-color:currentColor; }
  .step :global(.settings-input) { background:var(--surface-recessed); font-style:normal; }
  @media (max-width:720px) { .cloud-sheet { width:100%; max-width:100%; max-height:92%; margin:auto 0 0; border-radius:18px 18px 0 0; } .body { padding-bottom:calc(var(--space-5) + env(safe-area-inset-bottom)); } .close { width:36px; height:36px; } .row { min-height:50px; } .body :global(.wide) { min-height:44px; } }
  @media (prefers-reduced-motion:reduce) { .arrives { animation:none; } }
</style>

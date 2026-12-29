<script module lang="ts">
  import type { VirtualElement } from "@floating-ui/dom";
  import type { PageAction, PressAnswer } from "../../../../server/shared/pages";
  export type OpenAction = {
    action: PageAction;
    /** The button. One in HTML has only a place. */
    trigger: Element | VirtualElement;
    press_id: string;
    /** A person surely pressed this button. */
    sure: boolean;
    /** The button is in the page of an agent that asks first, so the box shows all that it sends. */
    closed?: boolean;
  } & ({ state: "asks" | "runs" } | { state: "done"; answer: PressAnswer } | { state: "failed"; error: unknown; said: string });
</script>

<script lang="ts">
  /** The box of Regular Staff at a button: it asks for what is missing, asks before a step, and says what was done. */
  import { untrack } from "svelte";
  import { floatingPanel } from "../../lib/floatingPanel";
  import { registerEscapeCloser } from "../../lib/keyboard/layer.svelte";
  import { popoverIn, popoverOut, settlePopover } from "../../lib/motion/popover";
  import { visible } from "../../lib/conversation/connectionCard";
  import { errorCode } from "../../lib/ui";
  import { sentLines } from "../../lib/actionButtons/sentLines";
  import Button from "../Button.svelte";
  import ErrorLine from "../ErrorLine.svelte";

  let { open, onrun, onclose }: { open: OpenAction; onrun: (answer: string) => void; onclose: () => void } = $props();
  /** The page can take the button away while a person types here. The box then stays where it is. */
  const place = untrack((): Element | VirtualElement => {
    const { trigger } = open;
    if (!(trigger instanceof Element)) return trigger;
    let last = trigger.getBoundingClientRect();
    return { contextElement: trigger, getBoundingClientRect: () => trigger.isConnected ? last = trigger.getBoundingClientRect() : last };
  });
  let panel = $state<HTMLElement>();
  let input = $state<HTMLInputElement>();
  let answer = $state("");
  const action = $derived(open.action);
  const direct = $derived(open.sure && action.ask === undefined && action.confirm === undefined && !(open.trigger instanceof Element));
  const message = $derived(action.do.kind === "send_message");
  const status = $derived((direct && open.state === "runs") || ((direct || message) && open.state === "done"));
  const mark = $derived(status && message);
  const go = $derived(action.box_button ?? (action.do.kind === "create_ticket" ? "Create" : "Send"));
  const shown = $derived(open.closed ? visible : (text: string) => text);
  const sends = $derived(open.closed ? sentLines(action, answer.trim()) : []);
  /** The button is another one now, so this box cannot press it. */
  const changed = $derived(open.state === "failed" && errorCode(open.error) === "revision_conflict");
  const question = $derived(action.confirm ?? (action.ask === undefined ? `${action.label.replace(/(?:…|\.{3})\s*$/, "").replace(/\?$/, "")}?` : null));

  function close(): void {
    const { trigger } = open;
    onclose();
    if (trigger instanceof HTMLElement) trigger.focus({ preventScroll: true });
  }
  $effect(() => registerEscapeCloser(() => { close(); return true; }));
  /** Only a sure press puts the keyboard in the answer. After any other press, the keys that a person
   *  types somewhere else must not send it. */
  function placed(): void {
    if (status && panel) settlePopover(panel);
    if (open.state === "asks") (open.sure && input ? input : panel)?.focus({ preventScroll: true });
  }
  function submit(event: SubmitEvent): void {
    event.preventDefault();
    if (changed) return;
    if (open.state === "failed") return onrun(open.said);
    if (action.ask !== undefined && !answer.trim()) return input?.focus();
    if (open.state === "asks") onrun(answer.trim());
  }
  function onpointerdown(event: PointerEvent): void {
    const target = event.target as Node;
    if (panel?.contains(target) || (open.trigger instanceof Element && open.trigger.contains(target))) return;
    onclose();
  }
</script>

<svelte:window {onpointerdown} />

<div class="box" class:popover-panel={!mark} class:mark class:status role={status ? "status" : "dialog"} aria-label={status ? undefined : action.label} tabindex="-1" popover="manual" data-action-box={open.state} bind:this={panel}
  in:popoverIn out:popoverOut {@attach floatingPanel(place, mark ? "right" : "bottom-start", placed)}>
  {#if status && open.state === "runs"}
    <p class="working"><span class="runs" aria-hidden="true"></span><span class:spoken={mark}>{message ? "Sending…" : "Creating…"}</span></p>
  {:else if open.state === "done"}
    <p class="done" role={status ? undefined : "status"}><svg viewBox="0 0 16 16" aria-hidden="true"><path d="m3.5 8.5 3 3 6-7" /></svg><span class:spoken={mark}>{open.answer.done}{#if !message}: {open.answer.what}{/if}</span></p>
  {:else}
    <form onsubmit={submit}>
      {#if open.state === "failed"}
        <div class="problem" role="alert"><ErrorLine error={open.error} /></div>
        {#if !changed}<Button type="submit">Try again</Button>
        {:else if open.said}<input value={open.said} aria-label={action.ask} readonly />{/if}
      {:else}
        {#if question}<p>{shown(question)}</p>{/if}
        {#if sends.length}<dl>{#each sends as { name, value } (name)}<dt>{name}</dt><dd>{value}</dd>{/each}</dl>{/if}
        {#if action.ask !== undefined}<input bind:this={input} bind:value={answer} placeholder={action.ask} aria-label={action.ask} autocomplete="off" readonly={open.state === "runs"} />{/if}
        <Button type="submit" variant="primary" aria-disabled={open.state === "runs"}><span class:runs={open.state === "runs"}>{go}</span></Button>
      {/if}
    </form>
  {/if}
</div>

<style>
  .box { box-sizing:border-box; width:max-content; max-width:min(400px, calc(100vw - 2 * var(--space-2))); padding:var(--space-2); overflow:auto; outline:0; background:var(--surface-raised); border-radius:calc(var(--radius-lg) + var(--space-1)); box-shadow:0 0 0 1px var(--border-raised),var(--shadow-float); color:var(--tone-primary); font-family:var(--font-ui); font-size:var(--type-row); line-height:20px; }
  form { display:flex; flex-wrap:wrap; align-items:center; justify-content:flex-end; gap:var(--space-2); margin:0; }
  p { flex:1 1 auto; margin:0; padding:var(--space-1) var(--space-2); overflow-wrap:anywhere; }
  dl { flex:1 0 100%; box-sizing:border-box; max-height:40vh; margin:0; padding:var(--space-1) var(--space-2); overflow:auto; font-size:var(--type-ui); }
  dt { color:var(--tone-tertiary); }
  dd { margin:0 0 var(--space-1); white-space:pre-wrap; overflow-wrap:anywhere; }
  input { flex:1 1 220px; box-sizing:border-box; min-width:0; height:32px; padding:0 10px; border:0; border-radius:var(--radius-md); outline:0; background:var(--popover-well); color:var(--tone-strong); font:inherit; }
  input::placeholder { color:var(--tone-tertiary); }
  .box.status { width:280px; height:56px; padding:0; }
  .status p { box-sizing:border-box; min-height:100%; align-items:center; padding:8px 14px; }
  .status svg { margin:0; }
  .box.mark { width:18px; height:18px; overflow:hidden; background:transparent; box-shadow:none; pointer-events:none; }
  .mark p { justify-content:center; padding:0; }
  .mark svg { width:18px; height:18px; }
  .spoken { position:absolute; width:1px; height:1px; overflow:hidden; clip-path:inset(50%); white-space:nowrap; }
  .working, .done { display:flex; gap:6px; }
  .working .runs { position:relative; width:14px; height:14px; }
  .done { color:var(--accent-done); }
  svg { flex:none; width:14px; height:14px; margin-top:3px; fill:none; stroke:currentColor; stroke-width:1.8; stroke-linecap:round; stroke-linejoin:round; }
  .problem { flex:1 1 220px; min-width:0; }
  .box :global(.button) { position:relative; }
  .runs { -webkit-text-fill-color:transparent; }
  .runs::after { content:""; position:absolute; inset:0; width:14px; height:14px; margin:auto; box-sizing:border-box; border:2px solid currentColor; border-right-color:transparent; border-radius:var(--radius-pill); animation:regular-staff-spin var(--motion-loop-spin) linear infinite; }
  @media (pointer:coarse) { input { height:40px; font-size:var(--type-input); } .box :global(.button) { height:var(--button-main-height); padding-inline:16px; } }
</style>

<script lang="ts">
  /** The buttons of a Manager on its page: our typical buttons, or HTML that draws them. The HTML
   *  only names a saved action. Regular Staff asks, does the press and says what it did. */
  import { getContext, onDestroy, type Snippet } from "svelte";
  import type { VirtualElement } from "@floating-ui/dom";
  import type { PageAction, PressAnswer } from "../../../../server/shared/pages";
  import { DONE_MS, FIRST_HEIGHT } from "../../lib/actionButtons/configuration";
  import { BUTTON_HOLDER, type ButtonHolder } from "../../lib/actionButtons/holder";
  import { serverRefused } from "../../lib/api";
  import { randomClientId } from "../../lib/clientIdentity";
  import { NOT_DONE_UNREACHABLE, reachRegularStaff } from "../../lib/connectionSign";
  import { mutateJson } from "../../lib/mutate";
  import { pressedAction, type FrameAct } from "../../lib/proposalCard/frame";
  import Button from "../Button.svelte";
  import SealedFrame from "../proposalCard/SealedFrame.svelte";
  import "../proposalCard/card.css";
  import ActionBox, { type OpenAction } from "./ActionBox.svelte";

  let { actions, file, frame }: {
    actions: readonly PageAction[];
    file?: string;
    /** A larger page that holds the buttons. It says what was pressed. */
    frame?: Snippet<[(press: FrameAct, trigger: VirtualElement) => void]>;
  } = $props();
  const holder = getContext<ButtonHolder | undefined>(BUTTON_HOLDER);

  let open = $state.raw<OpenAction | null>(null);
  let running = $state.raw<PageAction | null>(null);
  let done = $state.raw<{ action: PageAction; answer: PressAnswer } | null>(null);
  let forgetting: ReturnType<typeof setTimeout> | undefined;
  onDestroy(() => clearTimeout(forgetting));

  /** `sure` is false when a page can have pressed with a focus that it moved. Then Regular Staff asks first. */
  function press(action: PageAction, trigger: Element | VirtualElement, sure: boolean, closed = false): void {
    // The second of two quick presses finds the first one running, done or asking.
    if (!holder?.pressable || running || done?.action === action || open?.action === action) return;
    clearTimeout(forgetting);
    done = null;
    const next: OpenAction = { action, trigger, press_id: randomClientId(), sure, closed, state: "asks" };
    if (action.ask !== undefined || action.confirm !== undefined || !sure) open = next;
    else void run(next, "");
  }
  function onact(pressed: FrameAct, trigger: VirtualElement): void {
    const action = pressedAction(actions, pressed);
    if (action) press(action, trigger, pressed.direct, pressed.closed);
  }
  async function run(pressed: OpenAction, answer: string): Promise<void> {
    if (!holder || running) return;
    const { action, trigger } = pressed;
    const drawn = !(trigger instanceof Element);
    running = action;
    // A typical button shows itself that it works.
    open = open || drawn ? { ...pressed, state: "runs" } : null;
    try {
      await reachRegularStaff(NOT_DONE_UNREACHABLE);
      const said = await mutateJson<PressAnswer>(`${holder.path}/buttons/${encodeURIComponent(action.name)}/press`,
        { method: "POST", body: { press_id: pressed.press_id, answer, action } });
      done = { action, answer: said };
      if (open && trigger instanceof HTMLElement) trigger.focus({ preventScroll: true });
      open = drawn && !(said.opens_chat && holder.openChat) ? { ...pressed, state: "done", answer: said } : null;
      if (said.opens_chat) holder.openChat?.();
      forgetting = setTimeout(() => {
        if (open?.state === "done") open = null;
        done = null;
      }, DONE_MS);
    } catch (error) {
      // The server keeps its answer to a press_id. A press whose answer was lost asks for it again,
      // also if a proxy answered while the server restarted.
      open = { ...pressed, press_id: serverRefused(error) ? randomClientId() : pressed.press_id, state: "failed", error, said: answer };
    } finally {
      running = null;
    }
  }
</script>

{#snippet typical()}
  <div class="row">
    {#each actions as action (action.name)}
      {@const says = done?.action === action ? done.answer.done : null}
      <Button data-action-button={action.name} class="action-button" disabled={!holder?.pressable} aria-busy={running === action || undefined}
        onclick={(event) => press(action, event.currentTarget as HTMLElement, true)}>
        <span class="label" class:hidden={says !== null || running === action}>{action.label}</span>
        {#if says !== null}<span class="says" role="status"><svg viewBox="0 0 16 16" aria-hidden="true"><path d="m3.5 8.5 3 3 6-7" /></svg>{says}</span>
        {:else if running === action}<span class="says"><span class="spinner" aria-hidden="true"></span></span>{/if}
      </Button>
    {/each}
  </div>
{/snippet}

{#if frame}{@render frame(onact)}
{:else if file}
  <div class="sp-card own" data-own-buttons inert={!holder?.pressable}>
    {#key file}<SealedFrame id={file} title="Buttons" part scrolls firstHeight={FIRST_HEIGHT} instead={typical} {onact} />{/key}
  </div>
{:else}{@render typical()}{/if}
{#if open}
  <!-- One box for the whole press, so its words change in place. -->
  {#key open.action}<ActionBox {open} onrun={(answer) => { if (open) void run(open, answer); }} onclose={() => { if (!running) open = null; }} />{/key}
{/if}

<style>
  .row { display:flex; flex-wrap:wrap; gap:var(--space-2); }
  /* The button keeps its width while it says what it did. */
  .row :global(.action-button) { display:inline-grid; justify-items:center; }
  .label, .says { grid-area:1 / 1; }
  .label.hidden { visibility:hidden; }
  .says { display:inline-flex; align-items:center; gap:6px; color:var(--accent-done); }
  svg { width:14px; height:14px; fill:none; stroke:currentColor; stroke-width:1.8; stroke-linecap:round; stroke-linejoin:round; }
  .spinner { width:14px; height:14px; box-sizing:border-box; border:2px solid var(--tone-secondary); border-right-color:transparent; border-radius:var(--radius-pill); animation:regular-staff-spin var(--motion-loop-spin) linear infinite; }
  .own { display:block; }
  .own[inert] { opacity:.5; }
  .own :global(.sp-html[data-part]) { max-width:none; }
  @media (pointer:coarse) { .row :global(.action-button) { height:var(--button-main-height); padding-inline:16px; } }
</style>

<script module lang="ts">
  import { SvelteMap } from "svelte/reactivity";
  /** What is typed but not saved, by proposal. It outlives a closed popover and a skipped card. */
  const unsavedNotes = new SvelteMap<string, string>();
</script>

<script lang="ts">
  /** The Reviewer key of a waiting proposal, and the popover that moves its review. The User can
   *  say what the new Reviewer must check, so the move goes with Save, not with the pick. */
  import { tick } from "svelte";
  import type { TicketDetail } from "../lib/types";
  import { holderFromValue, holderOptionsFor, holderValue, reviewerLabel, reviewWaiting } from "../lib/ceilingHolder";
  import { NOT_DONE_UNREACHABLE, reachPanels } from "../lib/connectionSign";
  import { floatingPanel } from "../lib/floatingPanel";
  import { isMoving, move } from "../lib/motion/engine";
  import { registerEscapeCloser } from "../lib/keyboard/layer.svelte";
  import { fold } from "../lib/motion/fold";
  import { arrive, leave, SHEET_AWAY } from "../lib/motion/presence";
  import { linkLabels } from "../lib/markdownLinks";
  import { popoverIn, popoverOut } from "../lib/motion/popover";
  import Button from "./Button.svelte";
  import ErrorLine from "./ErrorLine.svelte";
  import ReviewerFace from "./ReviewerFace.svelte";
  import ReviewerName from "./ReviewerName.svelte";

  let { stage, stageLabel, detail, save }: {
    stage: string;
    stageLabel: string;
    detail: TicketDetail;
    save: (body: Record<string, unknown>) => Promise<unknown>;
  } = $props();

  const id = $props.id();
  const reviewer = $derived(detail.stage_reviewers?.[stage] ?? detail.ceiling_holder);
  const saved = $derived(holderValue(reviewer));
  const manager = $derived(detail.manager_id ? { id: detail.manager_id, title: detail.manager_title || "Manager" } : null);
  const options = $derived(holderOptionsFor(manager, reviewer));
  /** The Boss or the Manager: the one the User can hand this review to. */
  const agent = $derived(options.find((option) => option.value !== "owner")!);
  const agentName = $derived(agent.label === "Manager" ? "the Manager" : agent.label);
  const draftKey = $derived(`${detail.id}:${stage}:${detail.pending_proposal?.proposal_id}`);
  const note = $derived(unsavedNotes.get(draftKey) ?? "");

  let key = $state<HTMLButtonElement>();
  let panel = $state<HTMLElement>();
  let open = $state(false);
  let saving = $state(false);
  let failed = $state(false);
  /** Kept while its line folds away. */
  let error = $state<unknown>(null);
  let toAgent = $state(true);
  /** Follows the Ticket's Manager if that changes while the popover is open. */
  const choice = $derived(toAgent ? agent.value : "owner");
  /** The Reviewer when the popover opened. */
  let from = $state("owner");
  let shownReviewers: TicketDetail["stage_reviewers"];
  /** The Reviewer just saved, until the Ticket is read again. */
  let movedTo = $state<string | null>(null);
  $effect(() => { saved; movedTo = null; });
  const shown = $derived(open ? choice : movedTo ?? saved);
  const shownName = $derived(reviewerLabel(holderFromValue(shown)));
  const moves = $derived(choice !== from);

  function show(): void {
    from = saved;
    toAgent = from !== "owner";
    shownReviewers = detail.stage_reviewers;
    failed = false;
    open = true;
  }
  function close(returnFocus = false): void {
    if (saving) return;
    open = false;
    if (returnFocus) key?.focus();
  }
  // A scroll can hide the panel, and the focus with it. Escape still closes it then.
  $effect(() => open ? registerEscapeCloser(() => { close(true); return true; }) : undefined);
  async function saveMove(): Promise<void> {
    if (saving || !moves) return;
    const to = choice, draft = draftKey;
    // The radios are disabled while it saves, and a disabled radio drops the focus to the page.
    // There Ctrl+Enter approves the proposal, so the panel holds the focus.
    const radio = panel?.querySelector<HTMLElement>("input:focus");
    if (radio) panel!.focus({ preventScroll: true });
    saving = true;
    failed = false;
    try {
      await reachPanels(NOT_DONE_UNREACHABLE);
      await save({
        stage_reviewers: { [stage]: holderFromValue(to) },
        expected_stage_reviewers: shownReviewers,
        ...(from === "owner" && note.trim() ? { review_note: note } : {})
      });
      unsavedNotes.delete(draft);
      saving = false;
      movedTo = to;
      close(true);
    } catch (problem) {
      error = problem;
      failed = true;
      saving = false;
      await tick();
      if (document.activeElement === panel) radio?.focus({ preventScroll: true });
    }
  }
  /** The key widens or narrows to the face and name that roll in. */
  function followName(node: HTMLElement, _name: string) {
    const width = () => (node.lastElementChild as HTMLElement).offsetWidth;
    let before = width();
    return { update() {
      const now = width();
      move(node, { width: now }, "state", { from: isMoving(node) ? undefined : { width: before } });
      before = now;
    } };
  }
  /** The box grows with the note, up to the height CSS allows. A box with no width is not on screen yet. */
  function grow(node: HTMLTextAreaElement, _note: string) {
    let width = 0;
    const fit = () => { node.style.height = "auto"; node.style.height = `${node.scrollHeight + node.offsetHeight - node.clientHeight}px`; };
    const sizes = new ResizeObserver(() => { if (node.offsetWidth === width) return; width = node.offsetWidth; if (width) fit(); });
    sizes.observe(node);
    return { update: fit, destroy: () => sizes.disconnect() };
  }
  function onkeydown(event: KeyboardEvent): void {
    if (event.isComposing) return;
    if (event.key === "Escape") close(true);
    else if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
      // With Shift it is the key for Send back, which is not in here.
      if (!event.shiftKey) void saveMove();
    }
    else if (event.key === "Tab") {
      // Tab goes around inside the popover: the choice, the note, Save.
      const stops = [...panel!.querySelectorAll<HTMLElement>("input:checked, textarea, button")].filter((stop) => !stop.closest("[inert]"));
      const last = stops.length - 1, at = stops.indexOf(document.activeElement as HTMLElement);
      if (event.shiftKey ? at > 0 : at >= 0 && at < last) return;
      stops[event.shiftKey ? last : 0]?.focus();
    } else return;
    event.preventDefault();
    event.stopPropagation();
  }
  function onpointerdown(event: PointerEvent): void {
    const target = event.target as Node;
    if (open && !panel?.contains(target) && !key?.contains(target)) close();
  }
</script>

<svelte:window {onpointerdown} />

<button type="button" class="reviewer-key" class:is-open={open} bind:this={key} data-reviewer-heading={stage}
  title={shown === manager?.id ? linkLabels(manager.title) : undefined} aria-label={`${stageLabel} · ${reviewWaiting(holderFromValue(shown))}`} aria-haspopup="dialog" aria-expanded={open} aria-controls={open ? id : undefined}
  onclick={() => open ? close() : show()}><span class="name" use:followName={shownName}>{#key shownName}<span
    in:arrive={{ from: { opacity: 0, y: 14 }, timing: "state" }} out:leave={{ to: { opacity: 0, y: -14 } }}><ReviewerName value={shown} name={reviewWaiting(holderFromValue(shown))} close after /></span>{/key}</span></button>

{#if open}
  <div {id} class="review-move popover-panel" role="dialog" aria-modal="true" aria-label={`Who reviews ${stageLabel}`} tabindex="-1" popover="manual"
    data-ceiling-picker-panel bind:this={panel} {onkeydown} in:popoverIn={{ phone: { from: { ...SHEET_AWAY, scale: 0.96 } } }} out:popoverOut={{ phone: SHEET_AWAY }}
    {@attach floatingPanel(key, "bottom-end", () => panel?.querySelector<HTMLInputElement>("input:checked")?.focus({ preventScroll: true }))}>
    <div class="choice" role="radiogroup" aria-label="Reviewer" class:second={choice !== "owner"}>
      <!-- No key: a changed Manager keeps the radio, and the focus with it. -->
      {#each [options[0], agent] as option}
        <label data-scope-holder={option.value} title={option.detail && linkLabels(option.detail)}>
          <input type="radio" name={`${id}-reviewer`} value={option.value} checked={choice === option.value} disabled={saving}
            onchange={() => { toAgent = option.value !== "owner"; failed = false; }} />
          <ReviewerFace value={option.value} size={24} />
          {option.label}
        </label>
      {/each}
    </div>
    {#if !moves && detail.review_note}
      <p class="saved-note" data-review-note>{detail.review_note}</p>
    {/if}
    <div class="fold" inert={!moves} use:fold={{ open: moves, follows: false }}>
      <div>
        {#if from === "owner"}
          <textarea aria-label={`Notes for ${agentName}`} readonly={saving} use:grow={note} data-review-move-note placeholder={`Any notes for ${agentName}'s review`}
            value={note} oninput={(event) => unsavedNotes.set(draftKey, event.currentTarget.value)}></textarea>
        {/if}
        <div class="fold" use:fold={{ open: failed }}>
          <div class="problem" role="alert">{#if error}<ErrorLine {error} />{/if}</div>
        </div>
        <!-- Not disabled while it saves: a disabled button drops the focus, and the keyboard with it. -->
        <div class="foot"><Button variant="secondary" data-review-move-save aria-disabled={saving} aria-label={saving ? "Saving" : undefined} onclick={() => void saveMove()}><span class="save" class:saving>Save</span></Button></div>
      </div>
    </div>
  </div>
{/if}

<style>
  .reviewer-key { display:inline-flex; align-items:center; cursor:pointer; background:none; }
  .name { position:relative; display:flex; overflow:clip; overflow-clip-margin:1px; white-space:nowrap; }
  .name > span { display:flex; flex:none; }
  /* The name that rolls out takes no room. */
  .name > :global([inert]) { position:absolute; left:0; top:0; }
  .reviewer-key:focus-visible { outline:var(--focus-width) solid var(--focus-ring); outline-offset:2px; }
  .review-move { outline:0; width:340px; max-width:calc(100vw - 2 * var(--space-2)); padding:var(--space-3); overflow:auto; background:var(--surface-raised); border-radius:calc(var(--radius-lg) + var(--space-1)); box-shadow:0 0 0 1px var(--border-raised),var(--shadow-float); font-family:var(--font-ui); transform-origin:calc(100% - 48px) 0; }
  .choice { position:relative; display:grid; grid-template-columns:1fr 1fr; padding:3px; border-radius:var(--radius-lg); background:var(--cv-well); }
  /* The fill slides to the choice. */
  .choice::before { content:""; position:absolute; inset:3px 50% 3px 3px; border-radius:9px; background:var(--popover-choice-fill); box-shadow:var(--popover-choice-shadow); transition:transform var(--timing-move-duration) var(--timing-ease); }
  .choice.second::before { transform:translateX(100%); }
  label { position:relative; display:flex; align-items:center; justify-content:center; gap:var(--space-2); height:40px; border-radius:9px; color:var(--tone-secondary); font-size:var(--type-row); cursor:pointer; transition:color var(--timing-state-duration) var(--timing-ease); }
  label:is(:hover, :has(:checked)) { color:var(--tone-strong); }
  label :global(.felt-avatar) { opacity:.6; transition:opacity var(--timing-state-duration) var(--timing-ease); }
  label:is(:hover, :has(:checked)) :global(.felt-avatar) { opacity:1; }
  label:has(:focus-visible) { outline:var(--focus-width) solid var(--focus-ring); }
  input { position:absolute; inset:0; margin:0; opacity:0; cursor:pointer; }
  /* The clip leaves room for the focus ring. */
  .fold { overflow:clip; overflow-clip-margin:var(--space-1); }
  .problem { display:flow-root; }
  .foot { padding-top:10px; }
  .foot { display:flex; justify-content:flex-end; }
  textarea { display:block; width:100%; margin-top:10px; min-height:92px; max-height:232px; padding:10px var(--space-3); border:1px solid transparent; border-radius:var(--radius-lg); background:var(--cv-well); color:var(--tone-strong); font:inherit; font-size:var(--type-body); line-height:20px; resize:none; outline:0; transition:border-color var(--timing-state-duration) var(--timing-ease); }
  textarea:focus { border-color:var(--cv-control-edge); }
  textarea::placeholder { color:var(--tone-tertiary); }
  .saved-note { max-height:160px; margin:var(--space-2) 0 0; padding:0 var(--space-3) var(--space-1); overflow:auto; color:var(--tone-primary); font-size:var(--type-body); line-height:20px; white-space:pre-wrap; overflow-wrap:anywhere; }
  .problem :global(.error-line) { margin-top:var(--space-2); }
  .foot :global(.button) { position:relative; height:36px; padding-inline:18px; border-radius:var(--radius-lg); background:var(--popover-button-fill); }
  .foot :global(.button:hover) { background:var(--control-decision-fill-hover); color:var(--control-lit-ink); }
  .foot :global(.button[aria-disabled="true"]) { cursor:default; }
  /* The spinner keeps the button's ink, also on hover. */
  .save.saving { -webkit-text-fill-color:transparent; }
  .save.saving::after { content:""; position:absolute; inset:0; width:14px; height:14px; margin:auto; box-sizing:border-box; border:2px solid currentColor; border-right-color:transparent; border-radius:var(--radius-pill); animation:panels-spin var(--motion-loop-spin) linear infinite; }
  .problem :global(.error-line) { padding:0; background:none; color:var(--accent-error); font-size:var(--type-small); line-height:18px; }
  .problem :global(.error-message) { color:inherit; }
  .problem :global(.error-line::before) { display:none; }
  @media (prefers-reduced-motion:reduce) { .choice::before, label :global(.felt-avatar) { transition:none; } }
  @media (pointer:coarse) { label { height:44px; } textarea { font-size:var(--type-input); } }
</style>

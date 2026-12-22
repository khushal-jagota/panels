<script module lang="ts">
  import { SvelteMap } from "svelte/reactivity";
  /** What is typed but not saved, by Ticket and stage. It outlives a closed popover and a skipped card. */
  const unsavedNotes = new SvelteMap<string, string>();
</script>

<script lang="ts">
  /** The Reviewer key of a waiting proposal, and the popover that moves its review. The User can
   *  say what the new Reviewer must check, so the move goes with Save, not with the pick. */
  import type { TicketDetail } from "../lib/types";
  import { holderFromValue, holderOptionsFor, holderValue, reviewerLabel } from "../lib/ceilingHolder";
  import { NOT_DONE_UNREACHABLE, reachPanels } from "../lib/connectionSign";
  import { floatingPanel } from "../lib/floatingPanel";
  import { fold } from "../lib/motion/fold";
  import { arrive, leave, SHEET_AWAY } from "../lib/motion/presence";
  import Button from "./Button.svelte";
  import ErrorLine from "./ErrorLine.svelte";
  import FeltAvatar from "./avatars/FeltAvatar.svelte";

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
  const draftKey = $derived(`${detail.id}:${stage}`);
  const note = $derived(unsavedNotes.get(draftKey) ?? "");

  let key = $state<HTMLButtonElement>();
  let panel = $state<HTMLElement>();
  let open = $state(false);
  let saving = $state(false);
  let error = $state<unknown>(null);
  let choice = $state("owner");
  let shownReviewers: TicketDetail["stage_reviewers"];
  const moves = $derived(choice !== saved);
  const asks = $derived(moves && choice !== "owner");

  function show(): void {
    choice = saved === "owner" ? agent.value : saved;
    shownReviewers = detail.stage_reviewers;
    error = null;
    open = true;
  }
  function close(returnFocus = false): void {
    if (saving) return;
    open = false;
    if (returnFocus) key?.focus();
  }
  async function move(): Promise<void> {
    if (saving || !moves) return;
    saving = true;
    error = null;
    try {
      await reachPanels(NOT_DONE_UNREACHABLE);
      await save({
        stage_reviewers: { [stage]: holderFromValue(choice) },
        expected_stage_reviewers: shownReviewers,
        ...(asks && note.trim() ? { review_note: note } : {})
      });
      unsavedNotes.delete(draftKey);
      saving = false;
      close(true);
    } catch (problem) { error = problem; }
    finally { saving = false; }
  }
  function onkeydown(event: KeyboardEvent): void {
    if (event.isComposing) return;
    if (event.key === "Escape") close(true);
    else if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) void move();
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
  aria-label={`${stageLabel} · Reviewer ${reviewerLabel(reviewer)}`} aria-haspopup="dialog" aria-expanded={open} aria-controls={open ? id : undefined}
  onclick={() => open ? close() : show()}><span class="label">Reviewer</span>{reviewerLabel(reviewer)}</button>

{#if open}
  <div {id} class="review-move" role="dialog" aria-modal="true" aria-label={`Reviewer of ${stageLabel}`} tabindex="-1" popover="manual"
    data-ceiling-picker-panel bind:this={panel} {onkeydown} in:arrive={{ from: SHEET_AWAY }} out:leave={{ to: SHEET_AWAY }}
    {@attach floatingPanel(key, "bottom-end", () => panel?.querySelector<HTMLInputElement>("input:checked")?.focus({ preventScroll: true }))}>
    <div class="choice" role="radiogroup" aria-label="Reviewer" class:second={choice !== "owner"}>
      {#each [options[0], agent] as option (option.value)}
        <label data-scope-holder={option.value} title={option.detail}>
          <input type="radio" name={`${id}-reviewer`} value={option.value} checked={choice === option.value} disabled={saving}
            onchange={() => { choice = option.value; error = null; }} />
          {#if option.value !== "owner"}
            <FeltAvatar owner={option.value === "chief" ? { kind: "chief" } : { kind: "manager", id: option.value }} size={22} role="still" />
          {/if}
          {option.label}
        </label>
      {/each}
    </div>
    {#if !moves && detail.review_note}
      <p class="saved-note" data-review-note>{detail.review_note}</p>
    {/if}
    <div class="fold" inert={!asks} use:fold={{ open: asks }}>
      <div class="note">
        <textarea rows="4" aria-label={`Notes for ${agent.label === "Manager" ? "the Manager" : agent.label}`} readonly={saving} data-review-move-note
          placeholder={`Any notes for ${agent.label === "Manager" ? "the Manager" : agent.label}'s review`}
          value={note} oninput={(event) => unsavedNotes.set(draftKey, event.currentTarget.value)}></textarea>
      </div>
    </div>
    {#if error}<div class="problem" role="alert"><ErrorLine {error} /></div>{/if}
    <div class="fold" inert={!moves} use:fold={{ open: moves }}>
      <!-- Not disabled while it saves: a disabled button drops the focus, and the keyboard with it. -->
      <div class="foot"><Button variant="secondary" data-review-move-save aria-disabled={saving} onclick={() => void move()}>{saving ? "Saving…" : "Save"}</Button></div>
    </div>
  </div>
{/if}

<style>
  .reviewer-key { display:inline-flex; align-items:center; cursor:pointer; background:none; }
  .reviewer-key:focus-visible { outline:var(--focus-width) solid var(--focus-ring); outline-offset:2px; }
  .review-move { width:340px; max-width:calc(100vw - 2 * var(--space-2)); padding:var(--space-3); overflow:auto; background:var(--surface-raised); border-radius:var(--radius-lg); box-shadow:0 0 0 1px var(--border-raised),var(--shadow-float); font-family:var(--font-ui); transform-origin:100% 0; }
  .choice { position:relative; display:grid; grid-template-columns:1fr 1fr; padding:3px; border-radius:var(--radius-lg); background:var(--cv-well); }
  /* The fill slides to the choice. */
  .choice::before { content:""; position:absolute; inset:3px 50% 3px 3px; border-radius:9px; background:var(--surface-selected); transition:transform var(--timing-move-duration) var(--timing-ease); }
  .choice.second::before { transform:translateX(100%); }
  label { position:relative; display:flex; align-items:center; justify-content:center; gap:var(--space-2); height:36px; border-radius:9px; color:var(--tone-secondary); font-size:var(--type-row); cursor:pointer; transition:color var(--timing-state-duration) var(--timing-ease); }
  label:is(:hover, :has(:checked)) { color:var(--tone-strong); }
  label:has(:focus-visible) { outline:var(--focus-width) solid var(--focus-ring); }
  input { position:absolute; inset:0; margin:0; opacity:0; cursor:pointer; }
  /* The clip leaves room for the focus ring. */
  .fold { overflow:clip; overflow-clip-margin:var(--space-1); }
  .note, .foot { padding-top:var(--space-2); }
  .foot { display:flex; justify-content:flex-end; }
  textarea { display:block; width:100%; padding:10px var(--space-3); border:1px solid transparent; border-radius:var(--radius-lg); background:var(--cv-well); color:var(--tone-strong); font:inherit; font-size:var(--type-body); line-height:20px; resize:none; outline:0; transition:border-color var(--timing-state-duration) var(--timing-ease); }
  textarea:focus { border-color:var(--focus-ring); }
  textarea::placeholder { color:var(--tone-tertiary); }
  .saved-note { max-height:160px; margin:var(--space-2) 0 0; padding:0 var(--space-3) var(--space-1); overflow:auto; color:var(--tone-primary); font-size:var(--type-body); line-height:20px; white-space:pre-wrap; overflow-wrap:anywhere; }
  .problem { padding-top:var(--space-2); }
  /* The popover's own plane is close to a secondary button's fill. */
  .foot :global(.button) { background:var(--surface-selected); }
  .foot :global(.button:hover) { background:var(--control-decision-fill-hover); color:var(--control-lit-ink); }
  .foot :global(.button[aria-disabled="true"]) { opacity:.5; cursor:default; }
  @media (prefers-reduced-motion:reduce) { .choice::before { transition:none; } }
  @media (pointer:coarse) { label { height:44px; } textarea { font-size:var(--type-input); } }
</style>

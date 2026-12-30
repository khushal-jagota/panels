<script module lang="ts">
  import { SvelteMap } from "svelte/reactivity";
  /** What is typed but not saved, by proposal. It outlives a closed popover and a skipped card. */
  const unsavedNotes = new SvelteMap<string, string>();
</script>

<script lang="ts">
  /** The Reviewer key of a stage, and the window that chooses who reviews it. The User can say what the
   *  Reviewer must check, so a choice goes with Change, not with the pick. */
  import { tick, untrack } from "svelte";
  import { holderFromValue, isAgentValue, reviewWaiting, type HolderOption } from "../lib/ceilingHolder";
  import { NOT_DONE_UNREACHABLE, reachRegularStaff } from "../lib/connectionSign";
  import { floatingPanel } from "../lib/floatingPanel";
  import { isMoving, move } from "../lib/motion/engine";
  import { registerEscapeCloser } from "../lib/keyboard/layer.svelte";
  import { fold } from "../lib/motion/fold";
  import { arrive, leave, SHEET_AWAY } from "../lib/motion/presence";
  import { linkLabels } from "../lib/markdownLinks";
  import { popoverIn, popoverOut } from "../lib/motion/popover";
  import type { queries } from "../lib/queryCatalogue";
  import Button from "./Button.svelte";
  import ErrorLine from "./ErrorLine.svelte";
  import ReviewerAgentPicker from "./ReviewerAgentPicker.svelte";
  import ReviewerFace from "./ReviewerFace.svelte";
  import ReviewerName from "./ReviewerName.svelte";

  let { stage, stageLabel, saved, options, startAgent, readModels, noteKey, savedNote, start = false, clear, says = (value) => reviewWaiting(value === "none" ? null : holderFromValue(value)), onopen, save }: {
    stage: string;
    stageLabel: string;
    /** The value of the Reviewer now: `none`, or a value of lib/ceilingHolder. */
    saved: string;
    /** The choices next to an agent. */
    options: readonly HolderOption[];
    /** The agent that the window starts with when nobody chose one. */
    startAgent: string;
    readModels?: (refresh?: boolean) => ReturnType<typeof queries.backends>;
    /** Names the note that is typed but not saved. A window without it takes no note. */
    noteKey?: string;
    savedNote?: string | null;
    /** The key stands at the start of its row, with the face first. */
    start?: boolean;
    /** A way back to no choice at all. */
    clear?: HolderOption;
    says?: (value: string) => string;
    onopen?: () => void;
    save: (value: string, note: string) => Promise<unknown>;
  } = $props();

  const id = $props.id();
  const note = $derived(noteKey === undefined ? "" : unsavedNotes.get(noteKey) ?? "");

  let key = $state<HTMLButtonElement>();
  let panel = $state<HTMLElement>();
  let picker = $state<ReturnType<typeof ReviewerAgentPicker>>();
  let open = $state(false);
  let saving = $state(false);
  let failed = $state(false);
  /** Kept while its line folds away. */
  let error = $state<unknown>(null);
  let place = $state(0);
  let agent = $state(untrack(() => startAgent));
  /** Follows the Ticket's Manager if that changes while the window is open. */
  const choice = $derived(place < 0 ? clear!.value : options[place]?.value ?? agent);
  /** The Reviewer when the window opened. */
  let from = $state(untrack(() => saved));
  /** The Reviewer just saved, until the Ticket is read again. */
  let movedTo = $state<string | null>(null);
  $effect(() => { saved; movedTo = null; });
  const shown = $derived(open ? choice : movedTo ?? saved);
  const shownName = $derived(says(shown));
  const shownOption = $derived(options.find((option) => option.value === shown));
  const moves = $derived(choice !== from && (place !== options.length || !!picker?.canReview()));
  const takesNote = $derived(noteKey !== undefined && moves && choice !== "owner" && choice !== "none");
  /** The height of all that stands around the list of models: the choice, the model line, Change and the note. */
  const aroundModels = $derived(128 + (moves ? 46 : 0) + (takesNote ? 54 : 0));

  function show(): void {
    onopen?.();
    from = saved;
    agent = isAgentValue(saved) ? saved : startAgent;
    const at = options.findIndex((option) => option.value === saved);
    // A Ticket can still have a Reviewer that is no choice any more. The window then shows the one in its place.
    place = at >= 0 ? at : isAgentValue(saved) ? options.length : saved === clear?.value ? -1 : options.length - 1;
    failed = false;
    open = true;
  }
  function close(returnFocus = false): void {
    if (saving) return;
    open = false;
    if (returnFocus) key?.focus();
  }
  /** Escape closes the model picker first. */
  function stepBack(): void { if (!picker?.close()) close(true); }
  // A scroll can hide the panel, and the focus with it. Escape still closes it then.
  $effect(() => open ? registerEscapeCloser(() => { stepBack(); return true; }) : undefined);
  async function change(to = choice): Promise<void> {
    if (saving || to === from || (isAgentValue(to) && !picker?.canReview())) return;
    const draft = noteKey;
    // The radios are disabled while it saves, and a disabled radio drops the focus to the page.
    // There Ctrl+Enter approves the proposal, so the panel holds the focus.
    const radio = panel?.querySelector<HTMLElement>(".choice input:focus");
    if (radio) panel!.focus({ preventScroll: true });
    saving = true;
    failed = false;
    try {
      await reachRegularStaff(NOT_DONE_UNREACHABLE);
      await save(to, takesNote ? note.trim() : "");
      if (draft !== undefined) unsavedNotes.delete(draft);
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
  /** The note is one line, and grows with the text up to the height that CSS allows. */
  function grow(node: HTMLTextAreaElement, _note: string) {
    let width = 0;
    const fit = () => {
      const before = node.getBoundingClientRect().height;
      node.style.height = "0";
      node.style.height = `${node.scrollHeight}px`;
      const now = node.offsetHeight;
      if (before && now !== before) move(node, { height: now }, "state", { from: { height: before } });
    };
    const sizes = new ResizeObserver(() => { if (node.offsetWidth === width) return; width = node.offsetWidth; if (width) fit(); });
    sizes.observe(node);
    return { update: fit, destroy: () => sizes.disconnect() };
  }
  function onkeydown(event: KeyboardEvent): void {
    if (event.isComposing) return;
    if (event.key === "Escape") stepBack();
    else if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
      // With Shift it is the key for Send back, which is not in here.
      if (!event.shiftKey) void change();
    }
    else if (event.key === "Tab") {
      // Tab goes around inside the window: the choice, the agent, the note, Change.
      const stops = [...panel!.querySelectorAll<HTMLElement>("input:checked, textarea, button:not(:disabled)")].filter((stop) => !stop.closest("[inert]"));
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
  const titleOf = (option: HolderOption | undefined) => option?.detail ? linkLabels(option.detail) : undefined;
</script>

<svelte:window {onpointerdown} />

<button type="button" class="reviewer-key" class:is-open={open} bind:this={key} data-reviewer-heading={stage}
  title={titleOf(shownOption)} aria-label={`${stageLabel}, ${shownName}`} aria-haspopup="dialog" aria-expanded={open} aria-controls={open ? id : undefined}
  onclick={() => open ? close() : show()}><span class="name" use:followName={shownName}>{#key shownName}<span
    in:arrive={{ from: { opacity: 0, y: 14 }, timing: "state" }} out:leave={{ to: { opacity: 0, y: -14 } }}><ReviewerName value={shown} name={shownName} close={!start} after={!start} /></span>{/key}</span></button>

{#if open}
  <div {id} class="review-move popover-panel" class:wide={options.length > 2} role="dialog" aria-modal="true" aria-label={`Who reviews ${stageLabel}`} tabindex="-1" popover="manual"
    style:--reviewer-list-room={`calc(var(--panel-room) - ${aroundModels}px)`}
    data-ceiling-picker-panel bind:this={panel} {onkeydown} in:popoverIn={{ phone: { from: { ...SHEET_AWAY, scale: 0.96 } } }} out:popoverOut={{ phone: SHEET_AWAY }}
    {@attach floatingPanel(key, start ? "bottom-start" : "bottom-end", () => panel?.querySelector<HTMLInputElement>("input:checked, input")?.focus({ preventScroll: true }), 470)}>
    <div class="choice" role="radiogroup" aria-label="Reviewer" style:--places={options.length + 1} style:--place={place} class:four={options.length > 2} class:none={place < 0}>
      <!-- No key: a changed Manager keeps the radio, and the focus with it. -->
      {#each [...options, { value: agent, label: "Agent" }] as option, at}
        <label data-scope-holder={at === options.length ? "agent" : option.value} title={titleOf(option)}>
          <input type="radio" name={`${id}-reviewer`} value={option.value} checked={place === at} disabled={saving}
            onchange={() => { place = at; failed = false; }} />
          {#if option.value !== "none"}<span class="face">{#key at === options.length ? agent.split("/")[0] : ""}<span
            in:arrive={{ from: { opacity: 0, scale: .5 } }} out:leave={{ to: { opacity: 0, scale: .5 } }}><ReviewerFace value={option.value} size={24} /></span>{/key}</span>{/if}
          {option.label}
        </label>
      {/each}
    </div>
    <div class="fold" inert={place !== options.length} use:fold={{ open: place === options.length, follows: false, onclosed: () => picker?.reset() }}>
      <div class="agent"><ReviewerAgentPicker bind:this={picker} value={agent} read={readModels} disabled={saving} onchoose={(value) => { agent = value; failed = false; }} /></div>
    </div>
    {#if clear && from !== clear.value}
      <button type="button" class="clear" disabled={saving} data-reviewer-clear onclick={() => void change(clear.value)}>{clear.label}</button>
    {/if}
    {#if !moves && savedNote}
      <p class="saved-note" data-review-note>{savedNote}</p>
    {/if}
    <div class="fold" inert={!moves} use:fold={{ open: moves, follows: false }}>
      <div>
        <div class="fold" inert={!takesNote} use:fold={{ open: takesNote, follows: false }}>
          <div class="note"><textarea rows="1" aria-label="Notes for the review" readonly={saving} use:grow={note} data-review-move-note placeholder="Any notes for the review"
            value={note} oninput={(event) => { if (noteKey !== undefined) unsavedNotes.set(noteKey, event.currentTarget.value); }}></textarea></div>
        </div>
        <div class="fold" use:fold={{ open: failed }}>
          <div class="problem" role="alert">{#if error}<ErrorLine {error} />{/if}</div>
        </div>
        <!-- Not disabled while it saves: a disabled button drops the focus, and the keyboard with it. -->
        <div class="foot"><Button variant="secondary" data-review-move-save aria-disabled={saving} aria-label={saving ? "Saving" : undefined} onclick={() => void change()}><span class="save" class:saving>Change</span></Button></div>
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
  .review-move { outline:0; width:372px; max-width:calc(100vw - 2 * var(--space-2)); padding:var(--space-3); overflow:auto; background:var(--surface-raised); border-radius:calc(var(--radius-lg) + var(--space-1)); box-shadow:0 0 0 1px var(--border-raised),var(--shadow-float); font-family:var(--font-ui); transform-origin:calc(100% - 48px) 0; }
  .wide { width:396px; }
  .choice { position:relative; display:grid; grid-template-columns:repeat(var(--places), minmax(0, 1fr)); padding:3px; border-radius:var(--radius-lg); background:var(--cv-well); }
  /* The fill slides to the choice. */
  .choice::before { content:""; position:absolute; inset:3px auto 3px 3px; width:calc((100% - 6px) / var(--places)); transform:translateX(calc(var(--place) * 100%)); border-radius:9px; background:var(--popover-choice-fill); box-shadow:var(--popover-choice-shadow); transition:transform var(--timing-move-duration) var(--timing-ease); }
  label { position:relative; display:flex; align-items:center; justify-content:center; gap:7px; height:40px; border-radius:9px; white-space:nowrap; color:var(--tone-secondary); font-size:var(--type-row); cursor:pointer; transition:color var(--timing-state-duration) var(--timing-ease); }
  label:is(:hover, :has(:checked)) { color:var(--tone-strong); }
  .face { position:relative; display:grid; flex:none; width:24px; height:24px; opacity:.6; transition:opacity var(--timing-state-duration) var(--timing-ease); }
  .face > span { grid-area:1 / 1; display:grid; place-items:center; }
  label:is(:hover, :has(:checked)) .face { opacity:1; }
  /* Four choices stand closer together. */
  .four label { gap:5px; font-size:var(--type-small); }
  .four .face { width:20px; height:20px; }
  .four .face > span { zoom:.8333; }
  label:has(:focus-visible) { outline:var(--focus-width) solid var(--focus-ring); }
  input { position:absolute; inset:0; margin:0; opacity:0; cursor:pointer; }
  /* The clip leaves room for the focus ring. */
  .choice.none::before { opacity:0; }
  .clear { display:block; width:100%; margin-top:var(--space-1); padding:10px var(--space-3); border:0; border-radius:var(--radius-lg); background:none; color:var(--tone-secondary); font:inherit; font-size:var(--type-row); text-align:center; cursor:pointer; }
  .clear:hover { color:var(--tone-strong); }
  .fold { overflow:clip; overflow-clip-margin:var(--space-1); }
  .problem { display:flow-root; }
  .foot { padding-top:10px; }
  .foot { display:flex; justify-content:flex-end; }
  .agent, .note { padding-top:10px; }
  textarea { display:block; box-sizing:border-box; width:100%; min-height:44px; max-height:164px; padding:11px var(--space-3); scrollbar-width:none; border:1px solid transparent; border-radius:var(--radius-lg); background:var(--cv-well); color:var(--tone-strong); font:inherit; font-size:var(--type-body); line-height:20px; resize:none; outline:0; transition:border-color var(--timing-state-duration) var(--timing-ease); }
  textarea:focus { border-color:var(--cv-control-edge); }
  textarea::placeholder { color:var(--tone-tertiary); }
  .saved-note { max-height:160px; margin:var(--space-2) 0 0; padding:0 var(--space-3) var(--space-1); overflow:auto; color:var(--tone-primary); font-size:var(--type-body); line-height:20px; white-space:pre-wrap; overflow-wrap:anywhere; }
  .problem :global(.error-line) { margin-top:var(--space-2); }
  .foot :global(.button) { position:relative; height:36px; padding-inline:18px; border-radius:var(--radius-lg); background:var(--popover-button-fill); }
  .foot :global(.button:hover) { background:var(--control-decision-fill-hover); color:var(--control-lit-ink); }
  .foot :global(.button[aria-disabled="true"]) { cursor:default; }
  /* The spinner keeps the button's ink, also on hover. */
  .save.saving { -webkit-text-fill-color:transparent; }
  .save.saving::after { content:""; position:absolute; inset:0; width:14px; height:14px; margin:auto; box-sizing:border-box; border:2px solid currentColor; border-right-color:transparent; border-radius:var(--radius-pill); animation:regular-staff-spin var(--motion-loop-spin) linear infinite; }
  .problem :global(.error-line) { padding:0; background:none; color:var(--accent-error); font-size:var(--type-small); line-height:18px; }
  .problem :global(.error-message) { color:inherit; }
  .problem :global(.error-line::before) { display:none; }
  @media (prefers-reduced-motion:reduce) { .choice::before, .face { transition:none; } }
  @media (pointer:coarse) { label { height:44px; } textarea { font-size:var(--type-input); } }
</style>

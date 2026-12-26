<script lang="ts">
  import { CHIEF_LABEL } from "../../../../../../server/shared/identity.ts";
  import { tick, untrack } from "svelte";
  import type { PendingAttachment } from "../../../../lib/conversation/attachmentUploads/contracts";
  import { voiceNoteInBox } from "../../../../lib/conversation/voiceNotes.svelte";
  import { move, release } from "../../../../lib/motion/engine";
  import { fold } from "../../../../lib/motion/fold";
  import { MAKE_ROOM_MS } from "../../../../lib/motion/timings";
  import { KIND_NAMES, type PartKind } from "../../../../lib/settings/proposalShapes";
  import { proposalNote, type WorkflowSaves } from "../../../../lib/settings/workflowSaves.svelte";
  import type { ProposalTalk, TalkLine } from "../../../../lib/settings/proposalTalk.svelte";
  import { workspaceAddress } from "../../../../lib/workspaceAddress";
  import FeltAvatar from "../../../avatars/FeltAvatar.svelte";
  import Button from "../../../Button.svelte";
  import DraftComposer from "../../../conversation/DraftComposer.svelte";
  import NotSaved from "../NotSaved.svelte";
  import ShapeDrawing from "./ShapeDrawing.svelte";

  /* The shapes and the message to The Boss. They belong to the page and not to one stage, so they
     stand still while the stages change above them. */
  let { saves, stage, talk, hasShapes, cardBox, settled, onadd, ontake, onundo }: {
    saves: WorkflowSaves;
    /** The open stage, when it has a proposal. */
    stage: string | null;
    talk: ProposalTalk;
    /** A card with its own HTML has no shapes. */
    hasShapes: boolean;
    cardBox: () => DOMRect | null;
    /** The stage above stands still. */
    settled: () => Promise<void>;
    onadd: (kind: PartKind) => void;
    ontake: (event: PointerEvent, kind: PartKind) => void;
    onundo: () => void;
  } = $props();

  /** The bar arrives when the card starts this far above it, and leaves at the smaller distance.
   *  They differ, so that it never flickers. */
  const ARRIVE_PX = 74;
  const LEAVE_PX = 24;
  const KINDS = (Object.keys(KIND_NAMES) as PartKind[]).filter((kind) => kind !== "draft"); // It is the whole stage, not a part to add.

  let bar = $state<HTMLElement>();
  let content = $state<HTMLElement>();
  let away = $state(true);
  let stuck = $state(false);
  /** The bar takes room at the end of the stage. */
  let hasRoom = $state(false);
  let scroller: HTMLElement;

  export function top(): number {
    return bar && hasRoom && !away ? bar.getBoundingClientRect().top : window.innerHeight;
  }

  function look(): void {
    if (!bar || !hasRoom) return;
    const card = stage !== null ? cardBox() : null;
    const end = Math.min(window.innerHeight, scroller.getBoundingClientRect().bottom) - bar.offsetHeight;
    stuck = card !== null && card.bottom > end + 4;
    const isAway = card === null || (card.top > end - (away ? ARRIVE_PX : LEAVE_PX) && !bar.contains(document.activeElement));
    if (isAway === away) return;
    away = isAway;
    if (isAway) move(content!, { opacity: 0 }, "state", { hold: true });
    else move(content!, { opacity: 1, y: 0 }, "move", { from: { opacity: 0, y: 16 }, delay: MAKE_ROOM_MS });
  }

  /** The room opens and closes after the stage above took its height. */
  let turn = 0;
  $effect(() => {
    const wanted = stage !== null;
    untrack(() => void changeRoom(wanted));
  });
  async function changeRoom(wanted: boolean): Promise<void> {
    const mine = turn += 1;
    look();
    await settled();
    if (mine !== turn || !bar) return;
    if (wanted !== hasRoom) {
      const column = bar.parentElement!;
      const from = column.getBoundingClientRect().height;
      hasRoom = wanted;
      await tick();
      if (!bar) return;
      release(column);
      move(column, { height: column.getBoundingClientRect().height }, "move", { from: { height: from } });
    }
    look();
  }
  $effect(() => {
    let node = bar!.parentElement!;
    while (node.parentElement && !/auto|scroll/.test(getComputedStyle(node).overflowY)) node = node.parentElement;
    scroller = node;
    if (untrack(() => away)) move(content!, { opacity: 0 }, "state", { from: { opacity: 0 }, hold: true });
    const again = () => look();
    // The scroll of any box around the card moves it.
    document.addEventListener("scroll", again, { capture: true, passive: true });
    window.addEventListener("resize", again);
    const sizes = new ResizeObserver(again);
    sizes.observe(bar!.parentElement!);
    sizes.observe(bar!);
    return () => { document.removeEventListener("scroll", again, { capture: true }); window.removeEventListener("resize", again); sizes.disconnect(); };
  });

  /* ---------- The message ---------- */
  let uploads = $state<PendingAttachment[]>([]);
  // svelte-ignore state_referenced_locally
  const voice = voiceNoteInBox(() => talk.draftKey);
  const ready = $derived(Boolean(talk.text.trim() || uploads.length));
  $effect(() => talk.mount());
  function send(): void {
    if (!ready || voice.state.phase !== "idle") return;
    void talk.send(uploads);
  }

  const lines = $derived(talk.lines);
  const waiting = $derived(lines.filter((line) => line.state === "waiting"));
  /** Two that wait show both. Of more, the last one shows, and how many others wait. */
  const shownLines = $derived(waiting.length > 2 ? lines.filter((line) => line.state !== "waiting" || line === waiting.at(-1)) : lines);
  const answers = $derived(talk.answers);
  const flat = (text: string): string => text.replace(/\s*\n\s*/g, " ");
  // The words stay while their room closes.
  type Said = { lines: TalkLine[]; more: number; answer: string; canUndo: boolean; error: string | null };
  const said = $derived.by((): Said | null => (lines.length || answers.length || talk.error
    ? { lines: shownLines, more: waiting.length > 2 ? waiting.length - 1 : 0, answer: answers.map(({ answer }) => answer).join(" "), canUndo: talk.canUndo, error: talk.error } : null));
  let shown = $state.raw<Said | null>(null);
  $effect.pre(() => { if (said) shown = said; });
</script>

<div class="bar" class:bar--none={!hasRoom} data-proposal-bar data-stuck={stuck && !away ? "" : undefined} data-away={away ? "" : undefined} inert={away} role="group" aria-label="Change the proposal" bind:this={bar}>
  <div bind:this={content}>
    <!-- A card can be longer than the window, so what did not save shows here and not under it. -->
    {#if stage !== null}{#key stage}<NotSaved {saves} edit={saves.proposalProblem(stage)} note={saves.notes.get(proposalNote(stage))} head />{/key}{/if}
    <div class="shapes-fold" inert={!hasShapes} use:fold={{ open: hasShapes }}>
      <div class="shapes">
        {#each KINDS as kind (kind)}
          <button type="button" class="proposal-shape" data-shape={kind} aria-label={`Add ${KIND_NAMES[kind]}`} onclick={() => onadd(kind)} onpointerdown={(event) => ontake(event, kind)}>
            <ShapeDrawing {kind} /><span>{KIND_NAMES[kind]}</span>
          </button>
        {/each}
      </div>
    </div>
    <div class="talk" aria-live="polite" inert={!said} use:fold={{ open: said !== null, contentKey: "talk", onclosed: () => { shown = null; } }}>
      <div>
        {#if shown}
          {#each shown.lines as line (line.id)}
            <div class="line" class:line--failed={line.state !== "waiting"} data-talk-line={line.state}>
              {#if line.state === "waiting"}<span class="spinner" aria-hidden="true"></span>{/if}
              <span class="words">{flat(line.words)}</span>
              {#if line.state === "failed"}
                <i title={line.error}>It did not reach The Boss.</i>
                <Button variant="ghost" onclick={() => void talk.again(line)}>Try again</Button>
                <Button variant="ghost" onclick={() => void talk.edit(line)}>Edit</Button>
                <Button variant="ghost" onclick={() => void talk.remove(line)}>Remove</Button>
              {:else if line.state === "no_answer"}
                <i class="quiet">The Boss did not answer here.</i>
                <Button variant="ghost" href={workspaceAddress({ kind: "chief" })}>Open chat</Button>
                <Button variant="ghost" onclick={() => void talk.remove(line)}>Remove</Button>
              {:else if shown.more}<small>{shown.more} more</small>{/if}
            </div>
          {/each}
          {#if shown.answer}
            <div class="answer" data-talk-answer>
              <span role="img" aria-label={CHIEF_LABEL}><FeltAvatar owner={{ kind: "chief" }} role="still" size={24} /></span>
              <p>{shown.answer}</p>
              {#if shown.canUndo}<Button variant="ghost" onclick={onundo}>Undo</Button>{/if}
            </div>
          {/if}
          {#if shown.error}<p class="error" role="alert">{shown.error}</p>{/if}
        {/if}
      </div>
    </div>
    <div class="field">
      <DraftComposer draftKey={talk.draftKey} uploadDestination={{ kind: "chief", id: "chief", expected_conversation_id: talk.conversationId }}
        bind:uploads bind:value={() => talk.text, (text) => { talk.text = text; }} placeholder="Tell The Boss what to change…" label="Tell The Boss what to change"
        inputAttributes={{ "data-tell-the-boss": "" }} onsubmit={send} {voice}
        send={{ label: "Send", ready, allowWhileIntake: true, disabled: !ready, onclick: send }} />
    </div>
  </div>
</div>

<style>
  .bar { position:sticky; z-index:3; bottom:0; margin:var(--space-1) 0 -16px; padding:2px 0 16px; }
  .bar--none { display:none; }
  /* First the card makes room at the bottom. Then the shapes and the field rise into it. */
  .bar::before, .bar::after { content:""; position:absolute; z-index:-1; right:0; left:0; pointer-events:none; transition:opacity var(--timing-state-duration) var(--timing-ease); }
  .bar::after { inset-block:0; background:var(--surface-1); }
  .bar::before { bottom:100%; height:44px; background:linear-gradient(transparent, var(--surface-1)); opacity:0; }
  .bar[data-stuck]::before { opacity:1; }
  .bar[data-away] { pointer-events:none; }
  .bar[data-away]::before, .bar[data-away]::after { opacity:0; transition-delay:var(--timing-make-room); }
  .shapes-fold, .talk { overflow:hidden; }
  /* A shape rises under the pointer, and its edge must not be cut. */
  .shapes-fold { margin:-2px -8px -4px; }
  .shapes { display:grid; grid-template-columns:repeat(9, 1fr); padding:2px 2px 4px; }
  .proposal-shape { position:relative; display:grid; justify-items:center; gap:2px; min-width:0; padding:10px 0 7px; border:0; border-radius:var(--radius-md); background:none; color:var(--tone-secondary); font-family:var(--font-ui); font-size:var(--type-small); cursor:grab; touch-action:pan-x pan-y; transition:background-color var(--motion-fast) var(--motion-ease), color var(--motion-fast) var(--motion-ease); --focus-offset:calc(-1 * var(--focus-width)); }
  .proposal-shape :global(svg) { width:50px; height:28px; transition:transform var(--motion-base) var(--motion-ease); }
  .proposal-shape :global(svg text) { font-family:var(--font-ui); }
  @media (hover:hover) { .proposal-shape:hover :global(svg) { transform:translateY(-2px); } }
  @media (hover:hover) and (max-width:720px) { .proposal-shape:hover { background:var(--wash-selected); color:var(--tone-strong); } }
  .proposal-shape:active { cursor:grabbing; }
  .field { margin-top:6px; }

  .line { display:flex; flex-wrap:wrap; align-items:center; gap:2px var(--space-2); min-height:28px; padding:2px 14px 6px; color:var(--tone-secondary); font-size:var(--type-row); line-height:20px; }
  .line .words { flex:1 1 12rem; min-width:0; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
  .line small { color:var(--tone-tertiary); font-size:var(--type-small); }
  .line i { flex:1; color:var(--accent-error); font-size:var(--type-small); font-style:normal; }
  .line i.quiet { color:var(--tone-tertiary); }
  .line--failed { padding-bottom:4px; }
  .line--failed .words { flex-basis:100%; }
  .line :global(.button) { height:26px; padding:0 7px; font-size:var(--type-small); }
  .line :global(.button:last-child) { margin-right:-7px; }
  .spinner { flex:none; box-sizing:border-box; width:13px; height:13px; border:1.5px solid var(--border-hover); border-top-color:var(--tone-primary); border-radius:50%; animation:panels-spin var(--motion-loop-spin) linear infinite; }
  .answer { display:flex; align-items:flex-start; gap:var(--space-2); padding:0 0 8px 8px; color:var(--tone-primary); font-size:var(--type-row); line-height:20px; }
  .answer p { flex:1; min-width:0; margin:2px 0; text-wrap:pretty; overflow-wrap:anywhere; }
  .answer :global(.button) { height:24px; }
  .error { margin:0; padding:2px 14px 8px; color:var(--accent-error); font-size:var(--type-small); }
  @media (max-width: 720px) {
    .shapes-fold { margin-inline:-16px; }
    .shapes { display:flex; overflow-x:auto; padding-inline:12px; scrollbar-width:none; }
    .proposal-shape { flex:none; width:72px; }
  }
  @media (prefers-reduced-motion: reduce) { .spinner { animation:none; } .bar[data-away]::before, .bar[data-away]::after { transition-delay:0s; } }
</style>

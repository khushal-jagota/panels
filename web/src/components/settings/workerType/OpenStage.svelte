<script lang="ts">
  import { onDestroy, untrack, type Snippet } from "svelte";
  import type { InlineEditDraft } from "../../../lib/inlineEditDraft";
  import { renderMarkdownToElement, serializeMarkdownDomToSource } from "../../../lib/markdownPipeline";
  import { EVERY_STAGE } from "../../../lib/settings/workflowEdits";
  import type { WorkflowSaves } from "../../../lib/settings/workflowSaves.svelte";
  import type { StageOwnershipMode, WorkerTypeRecordStage } from "../../../lib/types";
  import ChoiceMenu from "../../ChoiceMenu.svelte";
  import InlineEdit from "../../InlineEdit.svelte";
  import PageActionsMenu from "../../pageHeader/PageActionsMenu.svelte";
  import NotSaved from "./NotSaved.svelte";
  import StageQuestions from "./StageQuestions.svelte";

  /* The open stage: its name, who owns it, its guidance and its review questions. `stage` is
     absent for the text that every stage gets. */
  let { saves, stage, guidance, isNew = false, sideways = false, earlier, later, proposal, onTypeName, onNamed, onMove, onRemove }: {
    saves: WorkflowSaves;
    stage?: WorkerTypeRecordStage;
    guidance: string;
    /** It has no name yet, and it is not saved. */
    isNew?: boolean;
    /** The path runs from left to right, so the menu says earlier and later. */
    sideways?: boolean;
    /** The stage that it goes in front of when it moves. Absent when it cannot move there. */
    earlier?: string;
    later?: string;
    /** What the stage hands over, under its questions. */
    proposal?: Snippet;
    onTypeName: (name: string | null) => void;
    /** A new stage got its name, or null when the person left it without one. */
    onNamed: (name: string | null) => void;
    onMove: (before: string) => void;
    onRemove: () => void;
  } = $props();

  const id = untrack(() => stage?.id ?? EVERY_STAGE);
  const isGone = $derived(saves.isGone(id));
  const canChange = $derived(stage !== undefined && !stage.is_terminal && !isGone);
  const draft: InlineEditDraft = { value: null, error: null, saving: false };
  const OWNERS: readonly { value: StageOwnershipMode; label: string }[] = [{ value: "worker", label: "Staff owned" }, { value: "user", label: "Paired" }];

  function saveGuidance(value: string, from: string): void {
    // The editor writes Markdown in its own style. Words that nobody changed stay as they are.
    if (value === from || value === serializeMarkdownDomToSource(renderMarkdownToElement(from))) return;
    saves.type({ kind: "text", stage: id, value }, from);
  }

  /* ---------- Name ---------- */
  let name = $state(untrack(() => stage?.label ?? ""));
  let from = untrack(() => name);
  let naming = $state(false);
  let input = $state<HTMLInputElement | null>(null);
  $effect(() => {
    const label = stage?.label ?? "";
    if (!naming && !isNew) name = label;
  });

  function startName(): void {
    // The window got the focus back, and the person still types the same name.
    if (naming) return;
    from = stage?.label ?? "";
    naming = true;
  }
  function typeName(): void { onTypeName(name); }

  function leaveName(event: FocusEvent): void {
    // The window lost the focus, and the person is still in the field.
    if (document.activeElement === input) return;
    const next = name.trim();
    naming = false;
    onTypeName(null);
    if (isNew) {
      const stays = event.relatedTarget instanceof Node && input?.closest("[data-open-stage]")?.contains(event.relatedTarget);
      if (next || stays) name = next || "New stage";
      onNamed(next || (stays ? "New stage" : null));
      return;
    }
    name = next || from;
    if (name !== from) saves.type({ kind: "name", stage: id, value: name }, from);
  }

  function nameKey(event: KeyboardEvent): void {
    if (event.isComposing) return;
    if (event.key === "Enter") { event.preventDefault(); input?.blur(); }
    if (event.key === "Escape") { event.preventDefault(); name = isNew ? "" : from; input?.blur(); }
  }

  function leave(event: FocusEvent & { currentTarget: HTMLElement }): void {
    // The window lost the focus, and the person still types here.
    if (!event.currentTarget.contains(document.activeElement)) saves.stopTyping();
  }

  /* The field can go before it loses the focus, for example when the person goes back. */
  onDestroy(() => {
    if (naming && isNew && name.trim()) onNamed(name.trim());
    if (naming && !isNew && name.trim() && name.trim() !== from) saves.type({ kind: "name", stage: id, value: name.trim() }, from);
    queueMicrotask(() => {
      if (draft.value !== null) saveGuidance(draft.value, draft.replaced ?? guidance);
      saves.stopTyping();
    });
  });

  const nameEdit = $derived(saves.editOf("name", id));
  const addEdit = $derived(saves.editOf("add", id));
  const headEdit = $derived(addEdit?.state === "failed" ? addEdit : nameEdit);
</script>

<div data-open-stage={id} onfocusin={() => { saves.typing = id; }} onfocusout={leave}>
  <div class="stage-head">
    {#if !stage}
      <h2 class="stage-name">Across the workflow</h2>
    {:else}
      <input class="stage-name" type="text" placeholder="Stage name" aria-label="Stage name" autocomplete="off" readonly={isGone} bind:value={name} bind:this={input}
        onfocus={startName} oninput={typeName} onblur={leaveName} onkeydown={nameKey} />
      {#if stage.ownership_mode === "command"}<span class="stage-command-owner">Command</span>
      {:else if canChange}
        <ChoiceMenu label="Stage ownership" variant="ghost" caret={false} options={OWNERS} value={stage.ownership_mode === "worker" ? "worker" : "user"} onchange={(value) => saves.own(id, value)} />
      {/if}
      {#if !stage.is_terminal && stage.id !== "needs_brief"}
        <PageActionsMenu label="Move or remove this stage" groups={[[
          { id: "earlier", label: sideways ? "Move earlier" : "Move up", disabled: !earlier || isGone, run: () => { if (earlier) onMove(earlier); } },
          { id: "later", label: sideways ? "Move later" : "Move down", disabled: !later || isGone, run: () => { if (later) onMove(later); } },
          { id: "remove", label: "Remove", destructive: true, run: onRemove }
        ]]} />
      {/if}
    {/if}
  </div>
  {#if stage}<NotSaved {saves} edit={headEdit} note={saves.notes.get(id)} head />{/if}

  {#if stage?.is_terminal}
    <p class="stage-end">The Ticket ends here.</p>
  {:else}
    {#if stage?.command}
      {@const command = stage.command}
      <section class="part" data-stage-command>
        <h3>Command</h3>
        <div class="command">
          <pre>{command.text}</pre>
          <p>Panels runs this in the worktree, with a limit of {command.time_limit_seconds} seconds{command.safe_to_rerun ? ". Safe to rerun" : ""}.{#if command.secret_names.length}{" "}Keys it can read: {command.secret_names.join(", ")}.{/if}</p>
        </div>
      </section>
    {/if}
    <section class="part">
      <h3>Guidance</h3>
      <div class="guidance worker-type-text">
        <InlineEdit value={guidance} markdown multiline ariaLabel="Guidance" {draft}
          placeholder={stage ? "What must this stage produce?" : "Instructions that apply to every stage"}
          onSave={async (raw, replaced) => saveGuidance(raw, replaced)} />
      </div>
      <NotSaved {saves} edit={saves.editOf("text", id)} />
    </section>
    {#if stage}
      <section class="part">
        <h3>Review questions</h3>
        <StageQuestions questions={stage.review_questions ?? []} onSave={(value, replaced) => saves.type({ kind: "questions", stage: id, value }, replaced)} />
        <NotSaved {saves} edit={saves.editOf("questions", id)} />
      </section>
      {@render proposal?.()}
    {/if}
  {/if}
</div>

<style>
  .stage-head { display:flex; align-items:center; gap:var(--space-1); min-height:34px; margin-bottom:var(--space-3); }
  .stage-head :global(.page-actions) { margin-right:-7px; }
  .stage-name { flex:1; min-width:0; height:34px; margin:0 0 0 -8px; padding:0 8px; border:0; border-radius:var(--radius-md); background:transparent; color:var(--tone-primary); font-family:var(--font-ui); font-size:16px; font-weight:var(--weight-title); letter-spacing:-0.005em; text-overflow:ellipsis; transition:background var(--motion-fast) var(--motion-ease), box-shadow var(--motion-fast) var(--motion-ease); }
  h2.stage-name { display:flex; align-items:center; }
  .stage-name::placeholder { color:var(--tone-faint-words); font-weight:400; }
  @media (hover:hover) { input.stage-name:hover:not(:focus, :read-only) { background:var(--state-step); } }
  input.stage-name:focus { background:var(--stage-ground); outline:0; box-shadow:inset 0 0 0 var(--border-hairline) var(--border-hover); caret-color:var(--accent-bright); }
  .stage-command-owner { flex:none; padding:0 var(--button-pad-x); color:var(--tone-tertiary); font-size:var(--type-button); }
  .stage-end { margin:0; color:var(--tone-tertiary); font-size:var(--type-body); }
  .part + .part { margin-top:var(--space-5); }
  .part > h3 { display:flex; align-items:center; min-height:20px; margin:0 0 var(--space-2); font-size:var(--type-small); font-weight:var(--weight-small); color:var(--tone-tertiary); }
  .command { padding:var(--space-4) var(--page-card-pad); border-radius:var(--page-card-radius); background:var(--stage-ground); color:var(--tone-tertiary); font-size:var(--type-small); }
  .command pre { margin:0 0 var(--space-2); color:var(--tone-primary); font:var(--type-code)/1.6 var(--font-mono); white-space:pre-wrap; overflow-wrap:anywhere; }
  .command p { margin:0; }

  .guidance { border-radius:var(--page-card-radius); background:var(--stage-ground); transition:box-shadow var(--motion-fast) var(--motion-ease); }
  .guidance:focus-within { box-shadow:inset 0 0 0 var(--border-hairline) var(--border-hover); }
  .guidance :global(.ed) { min-height:52px; padding:var(--space-4) var(--page-card-pad); border-radius:inherit; outline:0; }
  .guidance :global(.ed:is(:empty, [data-empty="true"])::before) { float:left; height:0; color:var(--tone-tertiary); font-style:normal; pointer-events:none; }
  @media (max-width: 720px) {
    .stage-name { height:40px; font-size:20px; }
    .part > h3 { margin-left:var(--page-card-pad); }
    .guidance { font-size:var(--type-input); }
    .guidance :global(.ed) { padding:14px 16px; }
  }
</style>

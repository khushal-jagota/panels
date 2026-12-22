<script lang="ts">
  import { createQuery } from "@tanstack/svelte-query";
  import { onDestroy, tick, untrack } from "svelte";
  import { COMPACT_LAYOUT_MEDIA_QUERY } from "../../../lib/compactLayout";
  import { move, type MotionValues } from "../../../lib/motion/engine";
  import { arrive, leave } from "../../../lib/motion/presence";
  import { closeWorkflowSaves, leaveWorkflowSaves, mustAskBeforeClose, openWorkflowSaves, reopenWorkflowSaves } from "../../../lib/settings/workerTypePages";
  import { queries } from "../../../lib/queryCatalogue";
  import { ProposalEditor } from "../../../lib/settings/proposalEditor.svelte";
  import { htmlOf } from "../../../lib/settings/proposalEdits";
  import { ProposalTalk } from "../../../lib/settings/proposalTalk.svelte";
  import { EVERY_STAGE, type StageField } from "../../../lib/settings/workflowEdits";
  import { queryClient } from "../../../lib/queryClient";
  import type { WorkerTypeRecord, WorkerTypeRecordStage } from "../../../lib/types";
  import OpenStage from "./OpenStage.svelte";
  import ProposalBar from "./proposal/ProposalBar.svelte";
  import StageProposal from "./proposal/StageProposal.svelte";
  import StageRail from "./StageRail.svelte";

  /* A Worker type's workflow: the path of its stages, and one open stage. Each change saves by
     itself (lib/settings/workflowSaves). */
  let { record }: { record: WorkerTypeRecord } = $props();
  const type = untrack(() => record.worker_type);
  const saves = openWorkflowSaves(type, untrack(() => record));
  $effect(() => { const stored = record; untrack(() => saves.receive(stored)); });

  /** A stage that has no name yet. It is not in the workflow until it has one. */
  let fresh = $state.raw<{ stage: WorkerTypeRecordStage; field: StageField } | null>(null);
  const shown = $derived(saves.shown);
  const stages = $derived.by((): WorkerTypeRecordStage[] => {
    const list = shown.stages;
    if (!fresh) return list;
    const end = list.findIndex((stage) => stage.is_terminal);
    return [...list.slice(0, end), fresh.stage, ...list.slice(end)];
  });

  let chosen = $state(untrack(() => saves.shown.stages[0]?.id ?? EVERY_STAGE));
  /** Where the open stage stood, for when somebody removes it. */
  let place = 0;
  const selected = $derived.by(() => {
    if (chosen === EVERY_STAGE || stages.some((stage) => stage.id === chosen)) return chosen;
    return stages[Math.max(0, untrack(() => place) - 1)]?.id ?? EVERY_STAGE;
  });
  const indexOf = (id: string): number => stages.findIndex((stage) => stage.id === id);
  $effect(() => { place = indexOf(selected); });
  let typedName = $state<string | null>(null);

  /* ---------- The proposal of the open stage ---------- */
  const editor = new ProposalEditor(saves);
  const messages = createQuery(() => queries.proposalMessages(type));
  const talk = new ProposalTalk(type, editor, () => messages.data?.messages ?? []);
  editor.beforeStep = () => talk.beforeStep();
  /** A new stage without a name and a command have no proposal. A stage that somebody removed keeps it only
   *  while the person types in it, or while it holds a change that did not save. */
  const hasProposal = (id: string): boolean => {
    const stage = stages.find((item) => item.id === id);
    if (stage === undefined || stage.is_terminal || stage.command || fresh?.stage.id === id) return false;
    return !saves.isGone(id) || (editor.stage === id && editor.details !== null) || saves.proposalProblem(id) !== undefined;
  };
  const proposalStage = $derived(hasProposal(selected) ? selected : null);
  $effect.pre(() => {
    const next = proposalStage;
    untrack(() => {
      if (editor.stage === next) return;
      editor.close();
      if (editor.stage !== null) talk.letAnswersGo();
      editor.stage = next;
    });
  });
  let part = $state<StageProposal>();
  let bar = $state<ProposalBar>();
  function undoProposal(): void {
    if (talk.canUndo) talk.undo();
    else editor.undo();
  }
  /** An answer lights the parts that it changed. */
  let answered = new Set<string>();
  $effect(() => {
    const news = talk.answers.filter(({ message_id }) => !answered.has(message_id));
    if (!news.length) return;
    answered = new Set([...answered, ...news.map(({ message_id }) => message_id)]);
    const change = news.findLast((answer) => answer.change)?.change;
    // The page reads the changed Worker type on the same signal.
    if (change) void queryClient.invalidateQueries({ queryKey: queries.workerTypeRecord(type).queryKey, exact: true }).then(() => tick()).then(() => editor.light(change.before, change.after));
  });

  const media = window.matchMedia(COMPACT_LAYOUT_MEDIA_QUERY);
  let sideways = $state(media.matches);
  const follow = () => { sideways = media.matches; };
  media.addEventListener("change", follow);

  /* ---------- One stage takes the place of another ---------- */
  let path: HTMLElement;
  let box: HTMLElement;
  /** 1 when the new stage comes after the old one. */
  let direction = $state(1);
  const beside = (distance: number): MotionValues => ({ opacity: 0, [sideways ? "x" : "y"]: distance * direction });

  let drawn = untrack(() => selected);
  let drawnAt = untrack(() => indexOf(selected));
  let tall = 0;
  let boxMoved: Promise<void> = Promise.resolve();
  $effect.pre(() => {
    if (selected === drawn) return;
    untrack(() => {
      direction = indexOf(selected) >= drawnAt ? 1 : -1;
      tall = box.getBoundingClientRect().height;
    });
  });
  $effect(() => {
    if (selected === drawn) { drawnAt = indexOf(selected); return; }
    saves.leaveStage(drawn);
    drawn = selected;
    drawnAt = untrack(() => indexOf(selected));
    const next = box.querySelector<HTMLElement>(`[data-stage-panel="${CSS.escape(selected)}"]`);
    if (!next) return;
    // The stage that leaves takes no room.
    for (const panel of box.children) panel.classList.toggle("stage-leaves", panel !== next);
    boxMoved = move(box, { height: next.offsetHeight }, "move", { from: { height: tall } }).finished;
  });

  function scrollerOf(node: HTMLElement): HTMLElement | null {
    for (let at = node.parentElement; at; at = at.parentElement)
      if (/auto|scroll/.test(getComputedStyle(at).overflowY)) return at;
    return null;
  }
  /** The start of the new stage must be on the screen. */
  function showTop(): void {
    const scroller = scrollerOf(path);
    if (!scroller) return;
    const above = path.getBoundingClientRect().top - scroller.getBoundingClientRect().top - (sideways ? 0 : 16);
    if (above >= 0) return;
    const calm = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    scroller.scrollTo({ top: scroller.scrollTop + above, behavior: calm ? "auto" : "smooth" });
  }

  function open(id: string): void {
    if (id === selected) return;
    typedName = null;
    chosen = id;
    showTop();
  }

  async function add(): Promise<void> {
    typedName = null;
    fresh = saves.newStage();
    chosen = fresh.stage.id;
    await tick();
    showTop();
    box.querySelector<HTMLInputElement>(`[data-stage-panel="${CSS.escape(chosen)}"] input`)?.focus({ preventScroll: true });
  }
  function named(name: string | null): void {
    if (!fresh) return;
    const { stage, field } = fresh;
    const end = saves.shown.stages.find((item) => item.is_terminal)?.id ?? "";
    fresh = null;
    if (name) saves.add({ ...stage, label: name }, { ...field, label: name }, end);
  }

  /** The stage that was removed last, until its save has an answer. */
  let leaving: string | null = null;
  function remove(id: string): void {
    const at = indexOf(id);
    if (fresh?.stage.id === id) fresh = null;
    else { leaving = id; saves.remove(id); }
    typedName = null;
    chosen = stages[Math.max(0, at - 1)]?.id ?? EVERY_STAGE;
  }
  function undoRemove(): void {
    const id = saves.removed?.stage.id;
    saves.undoRemove();
    leaving = null;
    if (id) open(id);
  }
  // A remove that did not save gives the stage back, with the reason under its name.
  $effect(() => {
    if (saves.removed || !leaving) return;
    const id = leaving;
    leaving = null;
    if (saves.notes.has(id)) untrack(() => open(id));
  });

  onDestroy(() => {
    editor.close();
    media.removeEventListener("change", follow);
    if (saves.removed) saves.forgetRemoved(saves.removed);
    // The last edit of the open stage goes to the line first.
    setTimeout(() => leaveWorkflowSaves(type));
  });
  const endEdit = () => { editor.close(); if (path.contains(document.activeElement)) (document.activeElement as HTMLElement).blur(); };
</script>

<svelte:window onbeforeunload={(event) => { if (mustAskBeforeClose(saves, endEdit)) event.preventDefault(); }} onpagehide={() => closeWorkflowSaves(saves, endEdit)} onpageshow={reopenWorkflowSaves} />

<div class="path" bind:this={path} data-worker-type-workflow>
  <StageRail {stages} {selected} {sideways} {typedName} removed={saves.removed} hasProblem={(id) => saves.hasProblem(id)}
    onSelect={open} onReorder={(id, before) => saves.move(id, before)} onAdd={() => void add()} onUndo={undoRemove} onForget={(removed) => saves.forgetRemoved(removed)} />
  <div class="column">
  <div class="stage" bind:this={box}>
    {#each [selected] as id (id)}
      {@const index = indexOf(id)}
      {@const stage = stages[index]}
      <div class="stage-panel" data-stage-panel={id} in:arrive={{ from: beside(18) }} out:leave={{ to: beside(-10) }}>
        <OpenStage {saves} {stage} guidance={(id === EVERY_STAGE ? shown.guidance : stage?.instructions) ?? ""} isNew={fresh?.stage.id === id} {sideways}
          earlier={index > 1 ? stages[index - 1]?.id : undefined}
          later={stages[index + 1]?.is_terminal ? undefined : stages[index + 2]?.id}
          onTypeName={(name) => { typedName = name; }} onNamed={named} onMove={(before) => saves.move(id, before)} onRemove={() => remove(id)}>
          {#snippet proposal()}
            {#if hasProposal(id)}
              <StageProposal bind:this={part} {editor} {saves} {type} stage={id} talkHasUndo={talk.canUndo} floor={() => bar?.top() ?? window.innerHeight} onundo={undoProposal} />
            {/if}
          {/snippet}
        </OpenStage>
      </div>
    {/each}
  </div>
  <ProposalBar bind:this={bar} {saves} {talk} stage={proposalStage} hasShapes={proposalStage !== null && htmlOf(editor.proposal) === null} settled={() => boxMoved}
    cardBox={() => part?.box() ?? null} onadd={(kind) => part?.openNew(editor.add(kind))} ontake={(event, kind) => part?.takeShape(event, kind)} onundo={undoProposal} />
  </div>
</div>

<style>
  .path { display:grid; grid-template-columns:200px minmax(0, 1fr); gap:var(--space-5); align-items:start; margin-left:-8px; }
  .column { min-width:0; }
  .stage { position:relative; min-width:0; }
  :global(.stage-panel.stage-leaves) { position:absolute; inset:0 0 auto; pointer-events:none; }
  @media (max-width: 720px) { .path { display:block; margin:0; } }
</style>

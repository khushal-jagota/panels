<script lang="ts">
  import { limitAttempts } from '../../../lib/conversation/limitRetry';
  import { isMessageRow, type ThreadController } from '../viewport/threadController.svelte';
  import type { SentMessage } from '../../../lib/conversation/sentMessages/fate';
  import ProjectedMessage from './ProjectedMessage.svelte';
  import { isWorkingNote, transcriptHistoryEdges, rowForBody } from '../../../lib/conversation/view/presentation';
  import { summarizeToolRun } from '../../../lib/conversation/toolCallPresentation';
  import type { ToolRunCounts } from '../../../lib/conversation/toolRunKind';
  import type { ToolCallRow as ToolCallRowType } from '../../../lib/conversation/transcript';
  import ToolRunSummary from '../ToolRunSummary.svelte';
  import { setContext, tick, untrack } from 'svelte';
  import { messageArrival, type MessageArrival } from '../../../lib/conversation/messageArrival';
  import { SvelteMap } from 'svelte/reactivity';
  import { openedRowsOf } from '../../../lib/conversation/openedRows';
  import type { ConversationViewReader } from '../../../lib/conversation/view/reader.svelte';
  import { compareItems } from '../../../lib/conversation/view/reader.svelte';
  import { selectThreadOutput } from '../../../lib/conversation/threadOutput';
  import type { ConversationViewItem, ConversationViewRow, ViewHistoryScope, ViewPageCursor } from '../../../lib/conversation/view/contracts';
  import type { BackendModel } from '../../../lib/conversation/wire';
  import type { CloudStatusLine } from '../../../lib/cloud/words';
  import { workedLines, type FinishedTurn } from '../../../../../server/shared/workedLine';
  import TurnAnchor from '../TurnAnchor.svelte';
  import ProjectedRow from './ProjectedRow.svelte';
  import HistoryGap from './HistoryGap.svelte';
  import ViewItem from './ViewItem.svelte';
  import LiveOutput from './LiveOutput.svelte';
  import TurnEndingItem from '../TurnEndingItem.svelte';
  import ConversationItem from '../items/ConversationItem.svelte';
  import { isOwnMessage, TURN_STOPPED_STATUS } from '../../../lib/conversation/transcript';
  let { initialRows, activityUncertain = false, cloudLine = null,
    destinationName, reader, controller, models, ownSenderLabel, outgoingMessages = [], withdrawnDisplayIds = new Set<string>(), onStopDrawingMessage, onSendAgain }: {
      initialRows: number;
      controller: ThreadController;
      outgoingMessages?: readonly SentMessage[];
      withdrawnDisplayIds?: ReadonlySet<string>;
      onStopDrawingMessage?: (id:string)=>Promise<void>|void;
      onSendAgain?: (id:string)=>Promise<void>|void;
      activityUncertain?: boolean;
      /** The start or the wake of a cloud computer, where no status line stands below. */
      cloudLine?: CloudStatusLine | null;
    destinationName?: string;
      reader: ConversationViewReader;
      models: readonly BackendModel[];
      ownSenderLabel: string | null;
  } = $props();
  let openRows = $derived(reader.openTools);
  let wholeDetails = new SvelteMap<string, string>();
  // Only a deferred ending needs a body read to discover that it has no visual
  // output. Keep the disposition, not the body, and bind it to that exact version.
  let emptyEndings = new SvelteMap<string, string>();
  const openRuns = $derived(openedRowsOf(reader.id).runs);
  const frame = $derived(controller.project(reader, outgoingMessages, withdrawnDisplayIds));
  const everyItem = $derived(frame.everyItem);
  const items = $derived(frame.items);
  const attempts = $derived(limitAttempts(frame.slots));
  const drawnSlots = $derived(attempts.slots);
  const clipped = $derived(drawnSlots.length > initialRows);
  const mounted = $derived(clipped ? drawnSlots.slice(-initialRows) : drawnSlots);
  // Apart from the frame: the live output changes for each streamed word, and the frame builds every row again.
  const liveOutput = $derived(selectThreadOutput(reader));
  const runSteps = $derived(frame.runSteps);
  const landing = new Set<string>();
  setContext<MessageArrival>(messageArrival, { take: key => landing.delete(key) });
  let newestDrawn: ConversationViewItem | null = null;
  let wroteOnScreen = false;
  // It runs before the rows are drawn, so a new row can ask if it must land.
  $effect.pre(() => {
      const showsEnd = reader.entryPhase === 'complete' && !reader.pages.some(page => page.scope.kind === 'timeline' && page.newer);
      const before = newestDrawn;
      for (const item of items) {
          if (before !== null && showsEnd && !wroteOnScreen && item.kind === 'row' && item.row_kind === 'agent_message' && compareItems(item, before) > 0) landing.add(item.key);
          if (newestDrawn === null || compareItems(item, newestDrawn) > 0) newestDrawn = item;
      }
      if (!showsEnd) newestDrawn = null;
      wroteOnScreen = liveOutput !== null;
  });
  function countedRun(group: ConversationViewItem & { kind: 'work_group' }): ToolRunCounts | null {
      const counted = group.call_summary;
      return counted === undefined ? null : { kinds: counted.kinds as ToolRunCounts['kinds'], failedCount: counted.failed_count };
  }
  function toggleRun(groupKey: string): void {
      if (openRuns.has(groupKey)) { openRuns.delete(groupKey); return; }
      openRuns.add(groupKey);
      if (!reader.pages.some(page => page.scope.kind === 'work_group' && page.scope.key === groupKey))
          void reader.expand({ kind: 'work_group', key: groupKey }, true);
  }
  const runRows = $derived.by(() => {
      const rows = new Map<string, ToolCallRowType[]>();
      const toolItems: (ConversationViewItem & { kind: 'row' })[] = [];
      for (const item of everyItem.values()) {
          if (item.kind === 'row' && item.row_kind === 'tool_call' && item.work_group_key !== null && item.body.kind === 'inline')
              toolItems.push(item);
      }
      toolItems.sort(compareItems);
      for (const item of toolItems) {
          const row = rowForBody(item, item.body.kind === 'inline' ? item.body.value : null as never);
          if (row.kind !== 'tool_call') continue;
          let list = rows.get(item.work_group_key!);
          if (list === undefined) rows.set(item.work_group_key!, (list = []));
          list.push(row);
      }
      return rows;
  });
  const historyEdges = $derived(transcriptHistoryEdges(reader.pages, items));
  const focus = $derived(reader.lens === 'focus');
  const workTurn = $derived(reader.status?.rest.background_work);
  const background = $derived(reader.status?.activity === 'background');
  const newestTurnKey = $derived.by(() => {
      let newest: ConversationViewItem | null = null;
      for (const item of everyItem.values())
          if (item.kind === 'turn' && (newest === null || compareItems(item, newest) > 0)) newest = item;
      return newest?.key ?? null;
  });
  function turnLineDrawn(item: ConversationViewItem & { kind: 'turn' }): boolean {
      if (focus && item.ending === 'failed') return false;
      const running = !item.settled || (stillWorking(item) && item.key === newestTurnKey);
      return !running && !item.stopped && item.ending !== 'interrupted';
  }
  const showWorking = $derived(focus && !activityUncertain && cloudLine === null &&
      (reader.status?.activity === 'working' || background && workTurn?.key === newestTurnKey) &&
      !reader.pages.some(page => page.scope.kind === 'timeline' && page.newer));
  function stillWorking(item: ConversationViewItem & { kind: 'turn' }): boolean {
      return background && workTurn?.key === item.key;
  }
  function hasPresentation(item: ConversationViewItem): boolean {
      if (item.kind === 'turn')
          return turnLineDrawn(item);
      if (item.kind === 'work_group')
          return reader.lens === 'full' && item.entry_count > 1;
      if (item.row_kind === 'token_usage')
          return false;
      if (item.row_kind !== 'turn_ended')
          return true;
      if (item.body.kind === 'deferred')
          return emptyEndings.get(item.key) !== endingVersion(item.body.reference);
      const body = item.body.value;
      return body.kind !== 'turn_ended' || body.ending !== 'completed' || body.automatic_compaction_result === 'not_compacted';
  }
  function endingVersion(reference: { body_id: string; version: string }): string {
      return JSON.stringify([reference.body_id, reference.version]);
  }
  type Rhythm = 'first' | 'turn' | 'break' | 'same' | 'item' | 'meta' | 'block' | 'row' | 'none';
  type Beat = 'own' | 'end' | 'work' | 'prose';
  /** A refused, uncertain or discarded message can carry no sender; its label decides. */
  function ownMessage(item: ConversationViewItem & { kind: 'row' }): boolean {
      const body = item.body.kind === 'inline' ? item.body.value : null;
      if (body === null || (body.kind !== 'prompt' && body.kind !== 'prompt_refused' && body.kind !== 'prompt_uncertain' && body.kind !== 'prompt_discarded')) return true;
      return isOwnMessage(body.sender ?? null, body.sender_label, ownSenderLabel);
  }
  function workingNote(item: ConversationViewRow): boolean {
      const body = item.body.kind === 'inline' ? item.body.value : null;
      return !(body?.kind === 'agent_message' && body.to_owner) && isWorkingNote(reader, item, everyItem);
  }
  const presentation = $derived.by(() => {
      const result = new Set<string>();
      for (const item of items)
          if (hasPresentation(item))
              result.add(item.key);
      return result;
  });
  const openedTurns = $derived.by(() => {
      const result = new Map<number, string>();
      for (const item of everyItem.values())
          if (item.kind === 'turn')
              result.set(item.order.sequence, item.key);
      return result;
  });
  function turnOf(item: ConversationViewItem | null): string | null {
      if (item === null) return null;
      if (item.kind === 'turn') return item.key;
      if (item.kind === 'row') return openedTurns.get(item.order.sequence) ?? item.turn_key;
      return item.turn_key;
  }
  /** Team draws a failed turn's own line after its failure. */
  function sharesLine(item: ConversationViewItem | null): item is ConversationViewItem & { kind: 'turn' } {
      return item?.kind === 'turn' && item.ending !== 'failed' && !stillWorking(item);
  }
  const worked = $derived.by(() => {
      if (reader.lens === 'full') return null;
      const drawn: (FinishedTurn | null)[] = [];
      for (const { item, local } of drawnSlots) {
          if (local === null && (item === null || !presentation.has(item.key) && !isMessageRow(item))) continue;
          drawn.push(local === null && sharesLine(item) ? { key: item.key, seconds: turnSeconds(item) } : null);
      }
      return workedLines(drawn);
  });
  /** A turn whose time another turn's line holds. */
  function inAnotherLine(item: ConversationViewItem | null): boolean {
      return worked !== null && sharesLine(item) && !worked.has(item.key);
  }
  function turnSeconds(item: ConversationViewItem & { kind: 'turn' }): number | null {
      return workTurn?.key === item.key ? workTurn.duration_seconds : item.duration_seconds;
  }
  const layout = $derived.by(() => {
      const result = new Map<string, Rhythm>();
      const before = new Set<string>();
      for (const boundary of historyEdges)
          if (boundary.anchorKey !== null && boundary.direction === 'older')
              before.add(boundary.anchorKey);
      let previous: Beat | null = null;
      let previousTurn: string | null = null;
      for (const slot of drawnSlots) {
          const item = slot.item;
          // A held page edge does not establish who is adjacent across the gap.
          if (item !== null && before.has(item.key)) previous = null;
          let beat: Beat | null;
          if (slot.local !== null) beat = 'own';
          else if (item === null || !presentation.has(item.key) && !isMessageRow(item) || inAnotherLine(item)) beat = null;
          else if (isMessageRow(item)) beat = item.kind === 'row' && ownMessage(item) ? 'own' : 'work';
          else if (item.kind === 'turn') beat = 'end';
          else if (item.kind === 'row' && item.row_kind === 'agent_message' && !workingNote(item)) beat = 'prose';
          else beat = 'work';
          if (beat === null) { result.set(slot.key, 'none'); continue; }
          const turn: string | null = (slot.local !== null ? null : turnOf(item)) ?? previousTurn;
          result.set(slot.key,
              previous === null ? 'first'
              : focus ? focusGap(previous, beat)
              : previous === 'prose' && beat === 'prose' && turn === previousTurn ? 'break'
              : beat === 'own' || messageBeat(previous) || previous === 'end' || turn !== previousTurn ? 'turn'
              : beat === 'work' && previous === 'work' ? 'row'
              : 'block');
          previous = beat;
          previousTurn = turn;
      }
      return { rhythm: result, endsWithMessage: messageBeat(previous), last: previous };
  });
  function focusGap(previous: Beat, beat: Beat): Rhythm {
      if (previous === 'end' || beat === 'end') return 'meta';
      if (previous === beat && messageBeat(beat)) return 'same';
      if ((previous === 'work' || beat === 'work') && previous !== 'own' && beat !== 'own') return 'item';
      return 'block';
  }
  const clockGap = $derived.by(() => {
      const previous = layout.last;
      return previous === null ? 'first' : focusGap(previous, 'prose');
  });
  const rhythm = $derived(layout.rhythm);
  function messageBeat(beat: Beat | null): boolean {
      return beat === 'own' || beat === 'prose';
  }
  const endsWithMessage = $derived(layout.endsWithMessage);
  const liveOutputDrawn = $derived(liveOutput !== null);
  let transcript = $state<HTMLDivElement>();
  let drawnGeneration: string | null = null;
  // Safari moves the thread when a streamed reply with a page gives way to its recorded message.
  $effect.pre(() => {
      const generation = liveOutput?.generation ?? null;
      const thread = untrack(() => transcript)?.closest('[data-conversation-thread]');
      const isLeaving = drawnGeneration !== null && generation !== drawnGeneration;
      drawnGeneration = generation;
      if (!isLeaving || !thread?.querySelector('[data-conversation-row="streaming"] iframe')) return;
      const top = thread.scrollTop;
      void tick().then(() => { thread.scrollTop = top; });
  });
  const stoppedLineDrawn = $derived(reader.status?.stopped_without_ending === true);
  const trailing = $derived(liveOutputDrawn ? 'live-output' : stoppedLineDrawn ? 'stopped' : null);
  $effect(() => { reader.discardedBodies; untrack(() => { wholeDetails.clear(); emptyEndings.clear(); }); });
  $effect(() => {
      const versions = new Map(items.flatMap(item => item.kind === 'row' && item.row_kind === 'turn_ended' && item.body.kind === 'deferred' ? [[item.key, endingVersion(item.body.reference)] as const] : []));
      for (const [key, version] of emptyEndings)
          if (versions.get(key) !== version)
              emptyEndings.delete(key);
  });
  $effect(() => { let bytes = 0; for (const [key, value] of [...wholeDetails].reverse()) {
      bytes += value.length * 2;
      if (bytes > 512 * 1024)
          wholeDetails.delete(key);
  } const held = new Set(items.flatMap(i => i.kind === 'row' && i.body.kind === 'inline' && i.body.value.kind === 'tool_call' ? [i.body.value.tool_call_id] : [])); if (openRows.size > 300)
      for (const key of openRows)
          if (!held.has(key))
              openRows.delete(key); });
  function edge(node: HTMLElement, request: {
      scope: ViewHistoryScope;
      cursor: ViewPageCursor;
      direction: 'older' | 'newer';
  }) {
      let current = request;
      const waits = () => current.scope.kind === 'timeline' && reader.waitsForMove(current.direction);
      const observer = new IntersectionObserver(entries => { if (entries[0]?.isIntersecting && !waits() && !['loading','placing','error'].includes(reader.entryPhase))
          void reader.load(current.scope, current.cursor, current.direction); }, { root: node.closest('[data-conversation-thread]'), rootMargin: '200% 0px' });
      observer.observe(node);
      $effect(() => { reader.entryPhase; waits(); observer.unobserve(node); observer.observe(node); });
      return { destroy: () => observer.disconnect(), update: (next: typeof request) => { current = next; observer.unobserve(node); observer.observe(node); } };
  }
  /**
   * Ask for a Focus head's scope only near the reader, since every retained head asking at once
   * could mean a hundred page reads.
   */
  function demand(node: HTMLElement, item: ConversationViewItem) {
      if (item.kind !== 'turn' && item.kind !== 'work_group') return { destroy: () => { } };
      const scope: ViewHistoryScope = { kind: item.kind === 'turn' ? 'turn' : 'work_group', key: item.key };
      const ask = (): void => {
          const openRun = item.kind === 'work_group' && openRuns.has(item.key);
          if (reader.lens === 'full' && !openRun || ['loading','placing','error'].includes(reader.entryPhase)) return;
          const opened = openRun || reader.isExpanded(scope) || (item.kind === 'work_group' && item.turn_key !== null && reader.isExpanded({ kind: 'turn', key: item.turn_key }));
          if (!opened) return;
          if (reader.pages.some(page => page.scope.kind === scope.kind && page.scope.key === scope.key)) return;
          void reader.expand(scope, true);
      };
      const observer = new IntersectionObserver(entries => { if (entries[0]?.isIntersecting) ask(); },
          { root: node.closest('[data-conversation-thread]'), rootMargin: '100% 0px' });
      observer.observe(node);
      $effect(() => { reader.entryPhase; observer.unobserve(node); observer.observe(node); });
      return { destroy: () => observer.disconnect() };
  }
</script>
{#snippet activityRow(item: ConversationViewRow, nested: boolean)}
  {@const tasks = runSteps.get(item.key)}
  {#snippet children()}
    <div class="task-children">
      {#each tasks ?? [] as child (child.key)}
        {@render activityRow(child, true)}
      {/each}
    </div>
  {/snippet}
  <ProjectedRow again={attempts.repeated.has(item.source_sequence)} {activityUncertain} {destinationName} {item} {reader} {everyItem} {models} {ownSenderLabel} {openRows} {wholeDetails}
    {nested} taskDetails={tasks ? children : undefined} onEmptyEnding={(reference)=>emptyEndings.set(item.key,endingVersion(reference))}/>
{/snippet}
<!-- A mode switch removes the old page as one subtree, without row-by-row layout. -->
{#key reader.lens}
<div class="c2-transcript" bind:this={transcript} data-conversation-transcript data-more-initial-rows={clipped || undefined}>
  {#if reader.status?.diagnostics_expired}<ConversationItem icon="info" label="Some diagnostic history expired." data-conversation-diagnostics-expired=""/>{/if}
  {#each reader.pages as page (`${page.scope.kind}:${page.scope.key}`)}
    {#if !clipped&&page.scope.kind==='timeline'&&page.older}<HistoryGap failed={reader.failedHistory==='older'} words="Earlier messages could not load." more={reader.waitsForMove('older') ? 'Earlier messages' : null} onmore={()=>reader.readOn('older')} onretry={()=>void reader.load(page.scope,page.older,'older')}/><div use:edge={{scope:page.scope,cursor:page.older,direction:'older'}} data-conversation-history-edge="older" aria-hidden="true"></div>{/if}
  {/each}
  {#each mounted as slot (slot.key)}
    {@const item = slot.item}
    {#each historyEdges.filter(boundary => boundary.direction === 'older' && boundary.anchorKey === item?.key) as boundary (`older:${boundary.scope.kind}:${boundary.scope.key}`)}
      <div use:edge={boundary} data-conversation-history-edge="older" aria-hidden="true"></div>
    {/each}
    {#if slot.local !== null || item !== null && isMessageRow(item)}
      <ViewItem itemKey={item?.key ?? slot.key} displayKey={slot.key} registerDisplayNode={controller.exits.register} rhythm={rhythm.get(slot.key) ?? 'block'}>
        <ProjectedMessage item={item?.kind === 'row' ? item : null} local={slot.local} {reader} {ownSenderLabel} {onStopDrawingMessage} {onSendAgain}/>
      </ViewItem>
    {:else if item !== null}
    {#if item.kind!=='row'||presentation.has(item.key)}
    <ViewItem itemKey={item.key} rhythm={rhythm.get(slot.key) ?? 'block'}>
      {#if item.kind==='turn'}
        <div use:demand={item}>
          {#if turnLineDrawn(item) && !inAnotherLine(item)}
          <TurnAnchor {focus} {activityUncertain} turns={worked?.get(item.key)?.turns} durationSeconds={worked?.get(item.key)?.seconds ?? turnSeconds(item)} workingSinceUnixMilliseconds={stillWorking(item) ? item.started_at_unix_milliseconds : null}/>
          {/if}
        </div>
      {:else if item.kind==='work_group'}
        {@const groupKey = item.key}
        <div use:demand={item} data-conversation-work-group data-conversation-work-expanded={openRuns.has(groupKey) ? 'true' : 'false'}>
          {#if presentation.has(groupKey)}
            <ToolRunSummary summary={summarizeToolRun(runRows.get(groupKey) ?? [], item.entry_count, countedRun(item))} open={openRuns.has(groupKey)} {activityUncertain} onToggle={() => toggleRun(groupKey)}>
              {#snippet steps()}
                {#each runSteps.get(groupKey) ?? [] as step (step.key)}
                  <ProjectedRow {activityUncertain} {destinationName} item={step} {reader} {everyItem} {models} {ownSenderLabel} {openRows} {wholeDetails} nested onEmptyEnding={() => {}}/>
                {/each}
              {/snippet}
            </ToolRunSummary>
          {/if}
        </div>
      {:else}
        {@render activityRow(item, false)}
      {/if}
    </ViewItem>
    {/if}
    {/if}
    {#each historyEdges.filter(boundary => boundary.direction === 'newer' && boundary.anchorKey === item?.key) as boundary (`newer:${boundary.scope.kind}:${boundary.scope.key}`)}
      <div use:edge={boundary} data-conversation-history-edge="newer" aria-hidden="true"></div>
    {/each}
  {/each}
  {#each historyEdges.filter(boundary => boundary.anchorKey === null) as boundary (`${boundary.direction}:${boundary.scope.kind}:${boundary.scope.key}`)}
    <div use:edge={boundary} data-conversation-history-edge={boundary.direction} aria-hidden="true"></div>
  {/each}
  {#if showWorking}
    <ViewItem itemKey="working" rhythm={clockGap}>
      <TurnAnchor focus active workingSinceUnixMilliseconds={reader.workStartedAt} />
    </ViewItem>
  {/if}
  {#if cloudLine}
    <ViewItem itemKey="cloud" rhythm={clockGap}>
      <TurnAnchor active label={cloudLine.words} workingSinceUnixMilliseconds={cloudLine.since_ms} />
    </ViewItem>
  {/if}
  {#if liveOutput}
    <ViewItem itemKey="live-output" rhythm={endsWithMessage ? 'turn' : 'block'}>
      {#key liveOutput.generation}<LiveOutput {reader} output={liveOutput}/>{/key}
    </ViewItem>
  {/if}
  {#if stoppedLineDrawn}<TurnEndingItem status={TURN_STOPPED_STATUS} data-conversation-row="turn_stopped" data-rhythm={endsWithMessage && trailing === 'stopped' ? 'turn' : undefined}/>{/if}
  {#each reader.pages as page (`${page.scope.kind}:${page.scope.key}`)}
    {#if page.scope.kind==='timeline'&&page.newer}<div use:edge={{scope:page.scope,cursor:page.newer,direction:'newer'}} data-conversation-history-edge="newer" aria-hidden="true"></div><HistoryGap failed={reader.failedHistory==='newer'} words="Later messages could not load." more={reader.waitsForMove('newer') ? 'Later messages' : null} onmore={()=>reader.readOn('newer')} onretry={()=>void reader.load(page.scope,page.newer,'newer')}/>{/if}
  {/each}
</div>
{/key}
<style>.task-children { padding: var(--cv-s1) 0 var(--cv-s1) var(--cv-s6); }
.c2-transcript{display:contents}[data-conversation-history-edge]{height:1px;flex:none;margin-block:-1px 0}</style>

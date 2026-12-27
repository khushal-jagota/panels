<script lang="ts">
  import { setContext } from 'svelte';
  import { messageMedia } from '../../../lib/chatMediaPreview';
  import { DiagnosticExpiredError, DIAGNOSTIC_EXPIRED_MESSAGE } from '../../../lib/conversation/diagnosticExpiry';
  import UserMessage from '../UserMessage.svelte';
  import WorkerStepMessage from '../WorkerStepMessage.svelte';
  import { placeInTranscript } from '../../../lib/conversation/openedRows';
  import SkeletonRegion from '../../SkeletonRegion.svelte';
  import { parseDeferredViewBody } from '../../../lib/markdown/workerClient';
  import { rowForBody } from '../../../lib/conversation/view/presentation';
  import { workerStepRefusal } from '../../../lib/conversation/transcript';
  import type { ConversationViewRow, ViewRowBody } from '../../../lib/conversation/view/contracts';
  import type { ConversationViewReader } from '../../../lib/conversation/view/reader.svelte';
  import type { SentMessage } from '../../../lib/conversation/sentMessages/fate';
  let { item, local, reader, ownSenderLabel, onStopDrawingMessage, onSendAgain }: {
    item: ConversationViewRow | null; local: SentMessage | null; reader: ConversationViewReader; ownSenderLabel: string | null;
    onStopDrawingMessage?: (id:string)=>Promise<void>|void; onSendAgain?: (id:string)=>Promise<void>|void;
  } = $props();
  placeInTranscript(() => ({ conversationId: reader.id, rowKey: item?.key ?? local?.messageId ?? '' }));
  setContext(messageMedia, () => item?.linked_media);
  let deferred = $state.raw<{version:string; body:ViewRowBody}|null>(null);
  let error = $state<string|null>(null);
  const presentationAttempt = $derived(item && reader.restorationAnchor?.key === item.key ? reader.restorationAttempt : 0);
  const version = $derived(item?.body.kind==='deferred' ? JSON.stringify(item.body.reference) : '');
  const body = $derived(item?.body.kind==='inline' ? item.body.value : deferred?.version===version ? deferred.body : null);
  const row = $derived(item && body ? rowForBody(item,body) : null);
  const prompt = $derived(row && (row.kind==='prompt'||row.kind==='prompt_refused'||row.kind==='prompt_uncertain'||row.kind==='prompt_discarded') ? row : null);
  $effect(()=>{
    presentationAttempt;
    if (item?.body.kind!=='deferred') return;
    const reference=item.body.reference; const requestedVersion=version; const abort=new AbortController(); error=null;
    void reader.body(reference,abort.signal).then(text=>parseDeferredViewBody(text,abort.signal)).then(body=>{if(!abort.signal.aborted)deferred={version:requestedVersion,body};}).catch(reason=>{if(!abort.signal.aborted){error=reason instanceof DiagnosticExpiredError ? DIAGNOSTIC_EXPIRED_MESSAGE : 'This message did not load.'; if(item)reader.failTextRestoration(item.key, reason instanceof DiagnosticExpiredError);}});
    return ()=>abort.abort();
  });
  $effect(()=>{if(item && body) { reader.textBodyReady(item.key, row && 'content' in row ? row.content : []); }});
</script>
<SkeletonRegion shape="block" loading={!prompt&&!local&&!error} loadingText="Loading conversation detail…">
  {#if prompt?.kind === 'prompt' && prompt.workerStep && !local}<WorkerStepMessage opener={prompt.workerStep} lens={reader.lens} conversationId={reader.id}/>
  {:else if prompt?.kind === 'prompt_refused' && prompt.workerStep && !local}<WorkerStepMessage opener={prompt.workerStep} lens={reader.lens} conversationId={reader.id} outcome={{ kind: "refused", reason: workerStepRefusal(prompt.reason, prompt.sentence), detail: prompt.sentence }}/>
  {:else if prompt?.kind === 'prompt_uncertain' && prompt.workerStep && !local}<WorkerStepMessage opener={prompt.workerStep} lens={reader.lens} conversationId={reader.id} outcome={{ kind: "uncertain" }}/>
  {:else if prompt || local}{#key presentationAttempt}<UserMessage presentationRowKey={item?.key ?? null} row={prompt} {local} conversationId={reader.id} {ownSenderLabel} {onStopDrawingMessage} {onSendAgain}/>{/key}{:else if error}<p class="c2-message-load-note" role="status">{error}</p>{/if}
</SkeletonRegion>
<style>
  .c2-message-load-note { margin: 0; color: var(--cv-t3); font-family: var(--cv-font); font-size: var(--cv-type-meta); line-height: var(--cv-leading-meta); }
</style>

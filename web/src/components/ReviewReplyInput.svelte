<script lang="ts">
  import { setContext } from "svelte";
  import { shownAnswers, type ReplyAnswers } from "../lib/replyAnswers.svelte";
  import ReplyTiles from "./ReplyTiles.svelte";
  import DraftComposer from './conversation/DraftComposer.svelte';
  import type {PendingAttachment, UploadDestination} from '../lib/conversation/attachmentUploads/contracts';
  import {voiceNoteInBox} from '../lib/conversation/voiceNotes.svelte';
  let {answers,uploadDestination,text=$bindable(''),intakeBusy=$bindable(false),voiceActive=$bindable(false),textKey,attachmentDisabled=false,sendDisabled=false,placeholder='Reply…',label='Reply',sendLabel='Send reply',preserveHeight=false,sending=false,note,onSend,onError}: {
    answers?:ReplyAnswers;uploadDestination:UploadDestination;text?:string;intakeBusy?:boolean;voiceActive?:boolean;textKey:string;attachmentDisabled?:boolean;sendDisabled?:boolean;placeholder?:string;label?:string;sendLabel?:string;preserveHeight?:boolean;sending?:boolean;note?:string;onSend:()=>Promise<void>|void;onError:(error:unknown)=>void;
  }=$props();
  setContext(shownAnswers, () => answers?.text ?? "");
  let uploads=$state.raw<PendingAttachment[]>([]);
  let sentText=$state<string | undefined>();
  let sentAttachments=$state<string[]>([]);
  let starting=$state(false);
  let locked=$derived(starting || sending);
  $effect(()=>{if(!locked) sentText=undefined;});
  let root=$state<HTMLDivElement|null>(null);
  let input=$state<HTMLTextAreaElement|null>(null);
  let held=$state<{box:number;input:number}|null>(null);
  const voice=voiceNoteInBox(()=>textKey);
  let hasReply=$derived(Boolean(text.trim() || uploads.length || answers?.text));
  $effect(()=>{voiceActive=voice.state.phase!=='idle';});
  export function focus(): void { input?.focus(); }
  async function submit():Promise<void>{
    if(answers?.waits || locked || sendDisabled || !hasReply || voice.state.phase!=='idle')return;
    sentText=text; sentAttachments=uploads.map(file=>file.fileName); starting=true;
    if(preserveHeight)held={box:Math.max(held?.box??0,root?.getBoundingClientRect().height??0),input:Math.max(held?.input??0,input?.getBoundingClientRect().height??0)};
    try { await onSend(); } finally { starting=false; }
    if(!text && !uploads.length)held=null;
  }

</script>

<div class="review-reply" bind:this={root} data-review-voice={voice.state.phase}>
  {#snippet tiles()}{#if answers}<ReplyTiles {answers}/>{/if}{/snippet}
  <DraftComposer beforeAttachments={answers?.text ? tiles : undefined} draftKey={textKey} {uploadDestination} bind:uploads bind:value={text} bind:input bind:intakeBusy {onError} {placeholder} {label} {attachmentDisabled} {held} disabled={locked}
    sentText={locked && sentText !== undefined ? sentText : null} sentAttachmentNames={locked ? sentAttachments : []}
    inputAttributes={{'data-review-reply':''}}
    onsubmit={()=>void submit()}
    send={{label:sendLabel,ready:hasReply,sending,allowWhileIntake:true,disabled:sendDisabled || answers?.waits || !hasReply,onclick:()=>void submit(),attributes:{'data-review-send':''}}}
    {voice}/>
  {#if note}<p class="review-reply-note" data-review-reply-note>{note}</p>{/if}
</div>

<style>
  .review-reply{margin-top:var(--space-4)}
  .review-reply-note{margin:var(--space-2) 0 0;font-size:var(--type-small);color:var(--text-faintest)}
</style>

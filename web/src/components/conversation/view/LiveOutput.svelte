<script lang="ts">
  import type { ConversationViewReader } from '../../../lib/conversation/view/reader.svelte';
  import type { ThreadOutput } from '../../../lib/conversation/threadOutput';
  import { DiagnosticExpiredError, DIAGNOSTIC_EXPIRED_MESSAGE } from "../../../lib/conversation/diagnosticExpiry";
  import MessagePieces from '../MessagePieces.svelte';
  import { placeInTranscript } from '../../../lib/conversation/openedRows';
  import ConversationItem from '../items/ConversationItem.svelte';
  import { setContext, untrack } from 'svelte';
  import { markdownLinkHrefs } from '../../../lib/markdownPipeline';
  import { targetFromHref } from '../../../lib/filePreview';
  import { readLinkedMedia, messageMedia } from '../../../lib/chatMediaPreview';
  import type { LinkedMedia } from '../../../lib/conversation/view/contracts';
  // Streamed text has no recorded row yet. Resolve new links before publishing this version.
  const media: LinkedMedia = {};
  // One name for every live text, so an opened one stays open when the next text starts.
  placeInTranscript(() => ({ conversationId: reader.id, rowKey: 'live' }));
  setContext(messageMedia, () => media);
  async function prepareMedia(value: string, signal: AbortSignal) {
      for (const href of markdownLinkHrefs(value)) {
          if (signal.aborted || targetFromHref(href).kind !== 'conversation-file') continue;
          const path = new URL(href, window.location.href).pathname;
          if (!(path in media)) media[path] = await readLinkedMedia(href, signal).catch(() => null);
      }
  }
  // The transcript keys this component by generation. Only appended bytes
  // change in place. Retiring the row also cancels all reads for that reply.
  let { reader, output }: {
      reader: ConversationViewReader;
      output: ThreadOutput;
  } = $props();
  const bytes = $derived(output.reference.byte_count);
  const controller = new AbortController();
  const { signal } = controller;
  let text = $state('');
  let arriving = $state(false);
  let expired = $state(false);
  let firstTextPending = $state(true);
  let loading = false;
  let timer: ReturnType<typeof setTimeout> | null = null;
  async function update(): Promise<void> {
      const { generation, reference } = output;
      // Reads are serial. A shorter prefix still belongs to this append-only
      // generation, even if another chunk arrived while HTTP was in flight.
      const current = () => !signal.aborted && generation === output.generation && reference.byte_count <= bytes;
      loading = true;
      try {
          const value = await reader.body(reference, signal);
          if (!current()) return;
          if (value.includes("/api/conversation/conversations/")) await prepareMedia(value, signal);
          if (!current()) return;
          expired = false;
          arriving = reader.liveOutputIsArrival(reference, text !== "");
          text = value;
      }
      catch (reason) {
          if (current() && reason instanceof DiagnosticExpiredError) {
              text = "";
              expired = true;
          }
      }
      finally {
          loading = false;
          if (current()) firstTextPending = false;
          if (!signal.aborted && reference.byte_count !== bytes) schedule();
      }
  }
  function schedule(): void {
      if (loading || timer !== null) return;
      timer = setTimeout(() => { timer = null; void update(); }, 100);
  }
  $effect(() => {
      void bytes;
      untrack(() => {
          if (firstTextPending && !loading && timer === null) void update();
          else schedule();
      });
  });
  $effect(() => () => {
      controller.abort();
      if (timer !== null) clearTimeout(timer);
  });
</script>
{#if expired}<ConversationItem icon="info" label={DIAGNOSTIC_EXPIRED_MESSAGE}/>{/if}
{#if firstTextPending && !text}<span class="c2-live-pending" aria-busy="true" data-conversation-live-output-pending></span>{/if}
{#snippet words()}<div class="cv-item-words"><MessagePieces content={[{ piece: 'text', text }]} conversationId={reader.id} growing/></div>{/snippet}
{#if text}<ConversationItem icon="edit" status="running" label="Writing" preview={text.trimStart().split("\n", 1)[0]} details={words} data-conversation-row="streaming" data-conversation-stream-arrival={arriving ? "true" : "false"}/>{/if}
<style>.c2-live-pending { display: none; }</style>

import { isOutcome } from '../../shared/conversation.ts';
import { createHash, randomUUID } from 'node:crypto';
import {
  closeSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readSync,
  readdirSync,
  renameSync,
  rmSync,
  writeFileSync,
  writeSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import type { StoredConversationEvent } from '../record/contracts.ts';
import * as event from '../events.ts';
import type {
  ConversationViewLens,
  ViewBodyChunk,
  ViewBodyReference,
  ViewLiveOutput,
} from './contracts.ts';
import { BODY_CHUNK_BYTES, SUBSCRIBER_CHANGE_LIMIT } from './configuration.ts';
import type { Segment } from './logic/layout.ts';
import { ViewBodyChanged, ViewBodyRequestInvalid } from './data/storage.ts';
const SPOOL_FLUSH_BYTES = BODY_CHUNK_BYTES;

interface ToolProgressEntry {
  payload: Buffer;
  revision: number;
}
interface LiveConversation {
  turn_key: string | null;
  revision: number;
  activity_at: number | null;
  spool: string | null;
  spool_fd: number | null;
  spool_dir_created: boolean;
  spool_flushed_bytes: number;
  spool_pending: Buffer[];
  spool_pending_bytes: number;
  spool_bytes: number;
  head_chunks: Buffer[];
  head_bytes: number;
  head_text: string | null;
  head_decoder: TextDecoder | null;
  head_finalized: boolean;
  output_generation: number;
  latest_tool_id: string | null;
  tool_progress: Map<string, ToolProgressEntry>;
  tool_progress_revision: number;
  waiting_messages_revision: number;
}
export class ViewSubscription {
  readonly owner: ConversationViewLiveOutput;
  readonly conversation_id: string;
  readonly lens: ConversationViewLens;
  readonly transcript: boolean;
  pending_changes = 0;
  overflow = false;
  closed = false;
  #wake = false;
  #needs_db_read = false;
  #waiting: (() => void) | null = null;
  constructor(
    owner: ConversationViewLiveOutput,
    conversation_id: string,
    lens: ConversationViewLens,
    transcript: boolean,
  ) {
    this.owner = owner;
    this.conversation_id = conversation_id;
    this.lens = lens;
    this.transcript = transcript;
  }
  notify(options: { durable: boolean; live_only?: boolean }): void {
    if (this.closed) {
      return;
    }
    if (!options.live_only) {
      this.#needs_db_read = true;
    }
    if (options.durable) {
      this.pending_changes++;
      if (this.pending_changes > SUBSCRIBER_CHANGE_LIMIT) {
        this.overflow = true;
      }
    }
    this.#signal();
  }
  consume_db_read(): boolean {
    const needed = this.#needs_db_read;
    this.#needs_db_read = false;
    return needed;
  }
  #signal(): void {
    this.#wake = true;
    this.#waiting?.();
    this.#waiting = null;
  }
  async next_wake(timeout_ms?: number): Promise<boolean | null> {
    if (!this.#wake) {
      const woke = await new Promise<boolean>((resolve) => {
        let timer: ReturnType<typeof setTimeout> | undefined;
        this.#waiting = () => {
          if (timer) {
            clearTimeout(timer);
          }
          resolve(true);
        };
        if (timeout_ms !== undefined) {
          timer = setTimeout(() => {
            this.#waiting = null;
            resolve(false);
          }, timeout_ms);
        }
      });
      if (!woke) {
        return null;
      }
    }
    this.#wake = false;
    this.pending_changes = 0;
    return !this.closed && !this.overflow;
  }
  close(): void {
    if (this.closed) {
      return;
    }
    this.closed = true;
    this.owner.forget(this);
    this.#signal();
  }
}
export interface OpenLiveContent {
  fd: number;
  close(): void;
}
export class ConversationViewLiveOutput {
  dock?: { id: string; turn: Segment };
  readonly runtime_epoch = randomUUID().replaceAll('-', '');
  #directory: string | undefined;
  #temporary = false;
  readonly #conversations = new Map<string, LiveConversation>();
  readonly #subscriptions = new Map<string, Set<ViewSubscription>>();
  readonly #waiting_for_program = new Set<string>();
  readonly #on_event: (
    event: Pick<StoredConversationEvent, 'conversation_id' | 'sequence' | 'payload'>,
  ) => void;
  constructor(
    directory?: string,
    on_event: (
      event: Pick<StoredConversationEvent, 'conversation_id' | 'sequence' | 'payload'>,
    ) => void = () => {},
  ) {
    this.#directory = directory;
    this.#on_event = on_event;
  }
  cleanup_stale_epochs(): void {
    if (this.#directory === undefined) {
      return;
    }
    mkdirSync(this.#directory, { recursive: true });
    for (const child of readdirSync(this.#directory, { withFileTypes: true })) {
      if (
        child.isDirectory() &&
        child.name.startsWith('epoch-') &&
        child.name !== `epoch-${this.runtime_epoch}`
      ) {
        rmSync(join(this.#directory, child.name), { recursive: true, force: true });
      }
    }
  }
  #root(): string {
    if (this.#directory === undefined) {
      this.#directory = mkdtempSync(join(tmpdir(), 'panels-view-output-'));
      this.#temporary = true;
    }
    const root = join(this.#directory, `epoch-${this.runtime_epoch}`);
    mkdirSync(root, { recursive: true });
    return root;
  }
  static #identity(value: string): string {
    return createHash('sha256').update(value).digest('hex');
  }
  #state(conversation_id: string, turn_key: string | null = null): LiveConversation {
    let state = this.#conversations.get(conversation_id);
    if (state === undefined) {
      state = {
        turn_key,
        revision: 0,
        activity_at: null,
        spool: null,
        spool_fd: null,
        spool_dir_created: false,
        spool_flushed_bytes: 0,
        spool_pending: [],
        spool_pending_bytes: 0,
        spool_bytes: 0,
        head_chunks: [],
        head_bytes: 0,
        head_text: null,
        head_decoder: null,
        head_finalized: false,
        output_generation: 0,
        latest_tool_id: null,
        tool_progress: new Map(),
        tool_progress_revision: 0,
        waiting_messages_revision: 0,
      };
      this.#conversations.set(conversation_id, state);
    }
    return state;
  }
  subscribe(
    conversation_id: string,
    lens: ConversationViewLens,
    options: {
      transcript: boolean;
      turn_key: string | null;
    },
  ): ViewSubscription {
    const subscription = new ViewSubscription(this, conversation_id, lens, options.transcript);
    let watchers = this.#subscriptions.get(conversation_id);
    if (watchers === undefined) {
      watchers = new Set();
      this.#subscriptions.set(conversation_id, watchers);
    }
    watchers.add(subscription);
    const state = this.#state(conversation_id, options.turn_key);
    if (state.turn_key !== options.turn_key) {
      this.#reset_turn(conversation_id, options.turn_key);
    }
    if (lens === 'full' && options.transcript && options.turn_key !== null) {
      this.#ensure_spool(conversation_id);
    }
    return subscription;
  }
  forget(subscription: ViewSubscription): void {
    const watchers = this.#subscriptions.get(subscription.conversation_id);
    watchers?.delete(subscription);
    if (watchers?.size === 0) {
      this.#subscriptions.delete(subscription.conversation_id);
    }
    const state = this.#conversations.get(subscription.conversation_id);
    if (state && state.spool === null && !watchers?.size) {
      this.#conversations.delete(subscription.conversation_id);
    }
  }
  static #close_spool_fd(state: LiveConversation): void {
    if (state.spool_fd !== null) {
      closeSync(state.spool_fd);
      state.spool_fd = null;
    }
  }
  static #flush_spool(state: LiveConversation): void {
    if (state.spool === null || state.spool_pending_bytes === 0) {
      return;
    }
    if (state.spool_fd === null) {
      mkdirSync(dirname(state.spool), { recursive: true });
      state.spool_dir_created = true;
      state.spool_fd = openSync(state.spool, 'a');
    }
    const chunk =
      state.spool_pending.length === 1
        ? state.spool_pending[0]
        : Buffer.concat(state.spool_pending, state.spool_pending_bytes);
    let written = 0;
    while (written < chunk.byteLength) {
      written += writeSync(state.spool_fd, chunk, written, chunk.byteLength - written);
    }
    state.spool_flushed_bytes += state.spool_pending_bytes;
    state.spool_pending = [];
    state.spool_pending_bytes = 0;
  }
  #reset_turn(conversation_id: string, turn_key: string | null): void {
    const state = this.#state(conversation_id);
    ConversationViewLiveOutput.#close_spool_fd(state);
    if (state.spool !== null && state.spool_dir_created) {
      rmSync(dirname(state.spool), { recursive: true, force: true });
    }
    state.turn_key = turn_key;
    state.spool = null;
    state.spool_dir_created = false;
    state.spool_flushed_bytes = 0;
    state.spool_pending = [];
    state.spool_pending_bytes = 0;
    state.spool_bytes = 0;
    state.head_chunks = [];
    state.head_bytes = 0;
    state.head_text = null;
    state.head_decoder = null;
    state.head_finalized = false;
    state.latest_tool_id = null;
    state.tool_progress.clear();
    state.output_generation++;
    state.revision++;
  }
  #ensure_spool(conversation_id: string): void {
    const state = this.#state(conversation_id);
    if (state.spool !== null || state.turn_key === null) {
      return;
    }
    const folder = join(this.#root(), ConversationViewLiveOutput.#identity(conversation_id));
    state.spool = join(folder, 'output.txt');
  }
  static #replace_content(path: string, contents: Uint8Array): void {
    writeFileSync(path + '.replacement', contents);
    renameSync(path + '.replacement', path);
  }
  publish_event({
    conversation_id,
    sequence,
    payload,
  }: Pick<StoredConversationEvent, 'conversation_id' | 'sequence' | 'payload'>): void {
    this.#on_event({ conversation_id, sequence, payload });
    if (this.dock?.id === conversation_id) this.dock = undefined;
    if (payload.kind === 'agent_turn_started' || payload.kind === 'turn_ended')
      this.#waiting_for_program.delete(conversation_id);
    const state = this.#conversations.get(conversation_id);
    if (state !== undefined) {
      if (
        (payload.kind === 'prompt' || payload.kind === 'agent_turn_started') &&
        state.turn_key === null
      ) {
        this.#reset_turn(conversation_id, `turn:e${sequence}`);
        if (
          [...(this.#subscriptions.get(conversation_id) ?? [])].some(
            (w) => w.lens === 'full' && w.transcript,
          )
        ) {
          this.#ensure_spool(conversation_id);
        }
      } else if (payload.kind === 'turn_ended') {
        this.#reset_turn(conversation_id, null);
        if (!this.#subscriptions.get(conversation_id)?.size) {
          this.#conversations.delete(conversation_id);
        }
      } else if (payload.kind === 'agent_message' && state.spool !== null) {
        ConversationViewLiveOutput.#close_spool_fd(state);
        if (state.spool_flushed_bytes > 0) {
          ConversationViewLiveOutput.#replace_content(state.spool, Buffer.alloc(0));
          state.spool_flushed_bytes = 0;
        }
        state.spool_pending = [];
        state.spool_pending_bytes = 0;
        state.spool_bytes = 0;
        state.head_chunks = [];
        state.head_bytes = 0;
        state.head_text = null;
        state.head_decoder = null;
        state.head_finalized = false;
        state.output_generation++;
        state.revision++;
      } else if (payload.kind === 'tool_call_finished' && state.spool !== null) {
        state.tool_progress.delete(ConversationViewLiveOutput.#identity(payload.tool_call_id));
        if (state.latest_tool_id === payload.tool_call_id) {
          state.latest_tool_id = null;
        }
      }
      if (isOutcome(payload) && payload.sender_message_id) state.waiting_messages_revision++;
      state.revision++;
    }
    for (const watcher of [...(this.#subscriptions.get(conversation_id) ?? [])]) {
      watcher.notify({ durable: true });
    }
  }
  publish_frame(conversation_id: string, frame: event.ConversationLiveTailFrame): void {
    const state = this.#conversations.get(conversation_id);
    if (state === undefined) {
      return;
    }
    state.activity_at = Date.now();
    state.revision++;
    if (frame instanceof event.HeldPromptsChangedFrame) state.waiting_messages_revision++;
    if (state.spool !== null) {
      if (frame instanceof event.AgentMessageDeltaFrame) {
        const encoded = Buffer.from(frame.text_delta);
        if (encoded.byteLength > 0) {
          if (!state.head_finalized) {
            const limit = BODY_CHUNK_BYTES + 3;
            const take = Math.min(encoded.byteLength, limit - state.head_bytes);
            if (take > 0) {
              const slice = take === encoded.byteLength ? encoded : encoded.subarray(0, take);
              state.head_chunks.push(slice);
              state.head_bytes += take;
              if (state.head_bytes < BODY_CHUNK_BYTES) {
                state.head_decoder ??= new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
                state.head_text =
                  (state.head_text ?? '') + state.head_decoder.decode(slice, { stream: true });
              } else {
                state.head_decoder = null;
                state.head_text = null;
                if (state.head_bytes >= limit) {
                  const combined =
                    state.head_chunks.length === 1
                      ? state.head_chunks[0]
                      : Buffer.concat(state.head_chunks, state.head_bytes);
                  state.head_text = ConversationViewLiveOutput.#decode_head(combined);
                  state.head_chunks = [];
                  state.head_finalized = true;
                }
              }
            }
          }
          state.spool_pending.push(encoded);
          state.spool_pending_bytes += encoded.byteLength;
          state.spool_bytes += encoded.byteLength;
          if (state.spool_pending_bytes >= SPOOL_FLUSH_BYTES) {
            ConversationViewLiveOutput.#flush_spool(state);
          }
        }
      } else if (frame instanceof event.ToolCallProgressFrame) {
        const digest = ConversationViewLiveOutput.#identity(frame.tool_call_id);
        state.tool_progress_revision++;
        state.tool_progress.set(digest, {
          payload: Buffer.from(frame.detail),
          revision: state.tool_progress_revision,
        });
        state.latest_tool_id = frame.tool_call_id;
      }
    }
    const live_only =
      frame instanceof event.AgentMessageDeltaFrame || frame instanceof event.ToolCallProgressFrame;
    for (const watcher of [...(this.#subscriptions.get(conversation_id) ?? [])]) {
      watcher.notify({ durable: false, live_only });
    }
  }
  publish_status_changed(conversation_id: string): void {
    const state = this.#conversations.get(conversation_id);
    if (state) {
      state.revision++;
    }
    for (const watcher of [...(this.#subscriptions.get(conversation_id) ?? [])]) {
      watcher.notify({ durable: false });
    }
  }
  /** The start of this agent waits while an update writes the files of its program. */
  set_waiting_for_program(conversation_id: string, waiting: boolean): void {
    if (waiting === this.#waiting_for_program.has(conversation_id)) return;
    if (waiting) this.#waiting_for_program.add(conversation_id);
    else this.#waiting_for_program.delete(conversation_id);
    this.publish_status_changed(conversation_id);
  }
  waiting_for_program(conversation_id: string): boolean {
    return this.#waiting_for_program.has(conversation_id);
  }
  status(conversation_id: string): readonly [number, number | null, number] {
    const state = this.#conversations.get(conversation_id);
    return state
      ? [state.revision, state.activity_at, state.waiting_messages_revision]
      : [0, null, 0];
  }
  output(conversation_id: string): ViewLiveOutput | null {
    const state = this.#conversations.get(conversation_id);
    if (!state?.spool || state.turn_key === null) {
      return null;
    }
    return {
      runtime_epoch: this.runtime_epoch,
      turn_key: state.turn_key,
      version: state.revision,
      byte_count: state.spool_bytes,
      reference: {
        body_id: 'live',
        version: `${this.runtime_epoch}:${state.turn_key}:${state.output_generation}`,
        byte_count: state.spool_bytes,
        media_type: 'text/markdown',
      },
    };
  }
  progress(conversation_id: string, tool_call_id?: string | null): ViewBodyReference | null {
    const state = this.#conversations.get(conversation_id);
    const identity = tool_call_id || state?.latest_tool_id;
    if (!state?.spool || !identity) {
      return null;
    }
    const digest = ConversationViewLiveOutput.#identity(identity);
    const entry = state.tool_progress.get(digest);
    if (entry === undefined) {
      return null;
    }
    return {
      body_id: 'progress:' + digest,
      version: `${this.runtime_epoch}:${entry.revision}`,
      byte_count: entry.payload.byteLength,
      media_type: 'text/plain',
    };
  }
  latest_tool_id(conversation_id: string): string | null {
    return this.#conversations.get(conversation_id)?.latest_tool_id ?? null;
  }
  static #decode_head(encoded: Buffer): string {
    let end = Math.min(BODY_CHUNK_BYTES, encoded.length);
    while (end < encoded.length && (encoded[end] & 0xc0) === 0x80) {
      end--;
    }
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(
      encoded.subarray(0, end),
    );
  }
  head_text(conversation_id: string): string | null {
    const state = this.#conversations.get(conversation_id);
    if (!state?.spool || state.spool_bytes === 0) {
      return null;
    }
    if (state.head_text !== null) {
      return state.head_text;
    }
    const combined =
      state.head_chunks.length === 1
        ? state.head_chunks[0]
        : Buffer.concat(state.head_chunks, state.head_bytes);
    state.head_text = ConversationViewLiveOutput.#decode_head(combined);
    return state.head_text;
  }
  static #decode_chunk(
    encoded: Buffer,
    reference: ViewBodyReference,
    offset: number,
  ): ViewBodyChunk {
    let end = Math.min(BODY_CHUNK_BYTES, encoded.length);
    while (end < encoded.length && (encoded[end] & 0xc0) === 0x80) {
      end--;
    }
    let text: string;
    try {
      text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(
        encoded.subarray(0, end),
      );
    } catch (error) {
      throw new ViewBodyRequestInvalid('Live body offset is not a UTF-8 boundary', {
        cause: error,
      });
    }
    const next_offset = offset + end;
    return {
      reference,
      offset,
      text,
      next_offset: next_offset < reference.byte_count ? next_offset : null,
    };
  }
  read_chunk(conversation_id: string, reference: ViewBodyReference, offset: number): ViewBodyChunk {
    const state = this.#conversations.get(conversation_id);
    if (!state?.spool) {
      throw new ViewBodyChanged('Live output belongs to an ended runtime turn');
    }
    if (reference.body_id === 'live') {
      const current = this.output(conversation_id);
      if (
        !current ||
        reference.version !== current.reference.version ||
        reference.byte_count > current.byte_count
      ) {
        throw new ViewBodyChanged('Live output source changed');
      }
      if (offset < 0 || offset > reference.byte_count) {
        throw new ViewBodyRequestInvalid('Live body offset is outside the source');
      }
      const length = Math.min(BODY_CHUNK_BYTES + 3, reference.byte_count - offset);
      if (state.spool_flushed_bytes === 0) {
        if (state.spool_pending.length > 1) {
          state.spool_pending = [Buffer.concat(state.spool_pending, state.spool_pending_bytes)];
        }
        const source = state.spool_pending[0] ?? Buffer.alloc(0);
        return ConversationViewLiveOutput.#decode_chunk(
          source.subarray(offset, offset + length),
          reference,
          offset,
        );
      }
      ConversationViewLiveOutput.#flush_spool(state);
      const fd = openSync(state.spool, 'r');
      let encoded: Buffer;
      try {
        encoded = Buffer.alloc(length);
        encoded = encoded.subarray(0, readSync(fd, encoded, 0, encoded.length, offset));
      } finally {
        closeSync(fd);
      }
      return ConversationViewLiveOutput.#decode_chunk(encoded, reference, offset);
    }
    if (reference.body_id.startsWith('progress:')) {
      const digest = reference.body_id.slice('progress:'.length);
      if (!/^[0-9a-f]{64}$/.test(digest)) {
        throw new ViewBodyRequestInvalid('Invalid progress identity');
      }
      const entry = state.tool_progress.get(digest);
      if (
        entry === undefined ||
        reference.version !== `${this.runtime_epoch}:${entry.revision}` ||
        reference.byte_count > entry.payload.byteLength
      ) {
        throw new ViewBodyChanged('Tool progress source changed');
      }
      if (offset < 0 || offset > reference.byte_count) {
        throw new ViewBodyRequestInvalid('Live body offset is outside the source');
      }
      const length = Math.min(BODY_CHUNK_BYTES + 3, reference.byte_count - offset);
      return ConversationViewLiveOutput.#decode_chunk(
        entry.payload.subarray(offset, offset + length),
        reference,
        offset,
      );
    }
    throw new ViewBodyRequestInvalid('Unsupported live body');
  }
  open_content(conversation_id: string, reference: ViewBodyReference): OpenLiveContent {
    this.read_chunk(conversation_id, reference, 0);
    const state = this.#conversations.get(conversation_id)!;
    if (reference.body_id === 'live') {
      ConversationViewLiveOutput.#flush_spool(state);
      if (!state.spool_dir_created || state.spool_flushed_bytes === 0) {
        mkdirSync(dirname(state.spool!), { recursive: true });
        state.spool_dir_created = true;
        if (state.spool_flushed_bytes === 0) {
          const init = openSync(state.spool!, 'a');
          closeSync(init);
        }
      }
      const fd = openSync(state.spool!, 'r');
      return { fd, close: () => closeSync(fd) };
    }
    const digest = reference.body_id.slice('progress:'.length);
    const entry = state.tool_progress.get(digest)!;
    mkdirSync(dirname(state.spool!), { recursive: true });
    state.spool_dir_created = true;
    const path = join(dirname(state.spool!), `tool-${digest}-${entry.revision}`);
    writeFileSync(path, entry.payload);
    const fd = openSync(path, 'r');
    rmSync(path, { force: true });
    return { fd, close: () => closeSync(fd) };
  }
  close_subscriptions(): void {
    for (const watchers of [...this.#subscriptions.values()]) {
      for (const watcher of [...watchers]) {
        watcher.close();
      }
    }
  }
  close(): void {
    this.dock = undefined;
    this.close_subscriptions();
    for (const id of [...this.#conversations.keys()]) {
      this.#reset_turn(id, null);
    }
    this.#conversations.clear();
    if (this.#directory !== undefined) {
      rmSync(
        this.#temporary ? this.#directory : join(this.#directory, `epoch-${this.runtime_epoch}`),
        { recursive: true, force: true },
      );
    }
  }
}

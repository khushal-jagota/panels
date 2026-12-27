/** The two view reads that can take long: open a conversation, and turn to another page of it. */
import type { ReadSql } from '../../core/database/contracts.ts';
import { current_attention } from '../publication/attention.ts';
import {
  CONVERSATION_VIEW_LENSES,
  VIEW_PROJECTION_VERSION,
  VIEW_PROTOCOL_VERSION,
  type ConversationViewLens,
  type ConversationViewPage,
  type ConversationViewSnapshot,
  type ViewHistoryScope,
  type ViewPageCursor,
} from './contracts.ts';
import { Selection } from './data/selection.ts';
import { read_page, ViewPageStale } from './data/storage.ts';
import { read_status, type LiveOutputFacts } from './status.ts';

function empty_page(conversation_id: string, lens: ConversationViewLens): ConversationViewPage {
  return {
    conversation_id,
    protocol_version: VIEW_PROTOCOL_VERSION,
    projection_version: VIEW_PROJECTION_VERSION,
    lens,
    scope: { kind: 'timeline', key: null },
    items: [],
    older: null,
    newer: null,
    body_bytes: 0,
  };
}

export interface OpeningRequest {
  conversation_id: string;
  lens: ConversationViewLens;
  transcript: boolean;
  running: boolean | null;
  live: LiveOutputFacts;
}
export function read_opening(sql: ReadSql, request: OpeningRequest): ConversationViewSnapshot {
  const { conversation_id, lens, transcript, running, live } = request;
  const view = new Selection(sql, conversation_id);
  const attention = current_attention(sql, [conversation_id]).get(conversation_id);
  const status = read_status(sql, conversation_id, lens, live, { running, attention }, view);
  const page = transcript
    ? read_page(sql, conversation_id, lens, { stopped: status.stopped_without_ending }, view)
    : empty_page(conversation_id, lens);
  return {
    page,
    coverage: { through_sequence: view.latest },
    status,
    supported_lenses: [...CONVERSATION_VIEW_LENSES],
  };
}

export interface PageRequest {
  conversation_id: string;
  lens: ConversationViewLens;
  scope?: ViewHistoryScope;
  cursor?: ViewPageCursor;
  direction: 'older' | 'newer';
  stopped: boolean;
}
/** An error loses its class between threads, so a stale cursor is an answer. */
export type PageAnswer = { page: ConversationViewPage } | { stale: string };
export function read_view_page(
  sql: ReadSql,
  { conversation_id, lens, ...options }: PageRequest,
): PageAnswer {
  try {
    return { page: read_page(sql, conversation_id, lens, options) };
  } catch (error) {
    if (error instanceof ViewPageStale) return { stale: error.message };
    throw error;
  }
}

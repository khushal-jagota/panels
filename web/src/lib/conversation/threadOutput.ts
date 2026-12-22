import type { ConversationViewReader } from './view/reader.svelte';
import type { ViewBodyReference } from './view/contracts';

export type ThreadOutput = { generation: string; reference: ViewBodyReference };

/** A recorded reply replaces the live body in the same frame. The next reply
 * can start in that turn before a client sees the empty intermediate body. */
export function selectThreadOutput(reader: Pick<ConversationViewReader, 'id' | 'lens' | 'status' | 'pages' | 'coverage'>): ThreadOutput | null {
    const output = reader.status?.live_output;
    if (reader.lens !== 'full' || !output?.byte_count) return null;
    const { runtime_epoch, turn_key, reference } = output;
    // A history request can see the saved row while the live connection
    // is paused at an older checkpoint. Wait for the matching status.
    if (reader.pages.some(page => page.items.some(item =>
        item.kind === 'row' && item.row_kind === 'agent_message' &&
        item.turn_key === turn_key && item.source_sequence > reader.coverage))) return null;
    // The reference version identifies the server's append-only output generation.
    // The byte count changes within it. Unrelated status changes bump output.version.
    return { generation: JSON.stringify([reader.id, runtime_epoch, turn_key, reference.version]), reference };
}

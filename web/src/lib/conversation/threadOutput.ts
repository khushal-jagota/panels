import type { ConversationViewReader } from './view/reader.svelte';
import type { ViewBodyReference } from './view/contracts';

export type ThreadOutput = { generation: string; reference: ViewBodyReference };

/**
 * A recorded reply must replace the live body in the same frame, or the next reply can briefly
 * show an empty body.
 */
export function selectThreadOutput(reader: Pick<ConversationViewReader, 'id' | 'lens' | 'status' | 'pages' | 'coverage'>): ThreadOutput | null {
    const output = reader.status?.live_output;
    if (reader.lens !== 'full' || !output?.byte_count) return null;
    const { runtime_epoch, turn_key, reference } = output;
    // A history request can see a saved row while the live connection is at an older checkpoint,
    // so output waits for the matching status.
    if (reader.pages.some(page => page.items.some(item =>
        item.kind === 'row' && item.row_kind === 'agent_message' &&
        item.turn_key === turn_key && item.source_sequence > reader.coverage))) return null;
    // The output generation key uses reference.version, since unrelated status changes bump
    // output.version.
    return { generation: JSON.stringify([reader.id, runtime_epoch, turn_key, reference.version]), reference };
}

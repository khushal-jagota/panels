import type { ConversationViewItem, ConversationViewLens, ConversationViewStatus } from './contracts';
import type { HeldPage } from './reader.svelte';

export type KeptConversation = {
    timeline: HeldPage;
    status: ConversationViewStatus;
    coverage: number;
    safeReadThroughSequence: number;
    newestReadWitness: ConversationViewItem | null | undefined;
};

export const KEPT_CONVERSATIONS = 8;
const kept = new Map<string, KeptConversation>();
const keyFor = (conversationId: string, lens: ConversationViewLens): string => `${lens}:${conversationId}`;

export function keepConversation(conversationId: string, lens: ConversationViewLens, value: KeptConversation): void {
    const key = keyFor(conversationId, lens);
    kept.delete(key);
    kept.set(key, value);
    while (kept.size > KEPT_CONVERSATIONS) kept.delete(kept.keys().next().value!);
}

export function keptConversation(conversationId: string, lens: ConversationViewLens): KeptConversation | null {
    const key = keyFor(conversationId, lens);
    const value = kept.get(key);
    if (value === undefined) return null;
    kept.delete(key);
    kept.set(key, value);
    return value;
}

export function forgetKeptConversation(conversationId: string, lens: ConversationViewLens): void { kept.delete(keyFor(conversationId, lens)); }

export function forgetKeptConversations(): void { kept.clear(); }

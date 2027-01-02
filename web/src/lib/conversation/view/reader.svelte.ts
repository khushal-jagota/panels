import { HISTORY_PAGE_ITEMS, HISTORY_PAGE_BODY_BYTES } from "../../../../../server/shared/conversation";
import { clientFetch } from "../../clientIdentity";
import { utf8ByteLength } from "../../encoding";
import type { ViewPageRequestOwner } from './requestContracts';
import { copyViewReaderAnchor } from './copyAnchor';
import { DiagnosticExpiredError, isDiagnosticExpiry } from '../diagnosticExpiry';
import { SvelteSet } from 'svelte/reactivity';
import type { ConversationViewItem, ConversationViewPage, ConversationViewSnapshot, ConversationViewStatus, ConversationViewLens, ViewPageCursor, ViewHistoryScope, ViewTailChanges, ViewTailDelta, ViewBodyReference, ViewMessageReceipts } from './contracts';
import { VIEW_PROJECTION_VERSION, VIEW_PROTOCOL_VERSION } from './contracts';
import { forgetKeptConversation, keepConversation, keptConversation } from './keptConversations';
export const READER_ITEMS = 300;
export const READER_BODY_BYTES = 512 * 1024;
// The phone has the same limit: `pagesAtOnce` in ConversationModel.swift.
const QUIET_PAGES_AT_ONCE = 3;
const timeline: ViewHistoryScope = { kind: 'timeline', key: null };
const byteSizes = new WeakMap<ConversationViewItem, number>();
function scopeKey(scope: ViewHistoryScope): string { return `${scope.kind}:${scope.key ?? ''}`; }
function sameScope(a: ViewHistoryScope, b: ViewHistoryScope): boolean { return a.kind === b.kind && a.key === b.key; }
function sameCursor(a: ViewPageCursor | null, b: ViewPageCursor | null): boolean {
    return a === null || b === null ? a === b : a.projection_version === b.projection_version
        && a.lens === b.lens && sameScope(a.scope, b.scope)
        && a.order.sequence === b.order.sequence && a.order.slot === b.order.slot;
}
export function compareItems(a: ConversationViewItem, b: ConversationViewItem): number { return a.order.sequence - b.order.sequence || a.order.slot - b.order.slot; }
function itemBytes(item: ConversationViewItem): number { const cached = byteSizes.get(item); if (cached !== undefined)
    return cached; const count = item.kind === 'row' && item.body.kind === 'inline' ? utf8ByteLength(JSON.stringify(item.body.value)) : 0; byteSizes.set(item, count); return count; }
export type { ViewReaderAnchor } from './anchorContracts';
import { LIVE_FEED_RETRY_MS, subscribeLive, type LiveLoss } from '../../liveSocket';
import type { ViewReaderAnchor, RestorationOutcome } from './anchorContracts';
export type HeldPage = {
    scope: ViewHistoryScope;
    items: ConversationViewItem[];
    older: ViewPageCursor | null;
    newer: ViewPageCursor | null;
};
export async function readMessageReceipts(conversationId: string, ids: readonly string[], signal?: AbortSignal): Promise<ViewMessageReceipts> {
    const response = await clientFetch(`/api/conversation/conversations/${encodeURIComponent(conversationId)}/view/receipts?${new URLSearchParams({ message_ids: JSON.stringify(ids.slice(0, 64)) })}`, { signal });
    if (!response.ok) throw new Error(`Conversation view: ${response.status}`);
    return await response.json() as ViewMessageReceipts;
}
export class ConversationViewReader {
    pages = $state.raw<readonly HeldPage[]>([]);
    status = $state.raw<ConversationViewStatus | null>(null);
    workStartedAt = $derived(this.status?.rest.background_work?.started_at_unix_milliseconds
        ?? this.status?.rest.latest_turn?.started_at_unix_milliseconds ?? null);
    coverage = $state(0);
    /** Stream progress is not evidence that a retained history window took a row. */
    safeReadThroughSequence = $state(0);
    // undefined: no current newest evidence; null: an authoritative empty timeline.
    private newestReadWitness: ConversationViewItem | null | undefined = undefined;
    /** The way in which the timeline could not load more, until it can. */
    failedHistory = $state<'older' | 'newer' | null>(null);
    /**
     * Quiet turns share one line, so a page of them fills no space. These are the pages in a row
     * that added only quiet turns; at the limit, the chat waits for the User to move.
     */
    private quietPages = $state.raw({ older: 0, newer: 0 });
    waitsForMove(direction: 'older' | 'newer'): boolean { return this.quietPages[direction] >= QUIET_PAGES_AT_ONCE; }
    readOn(direction: 'older' | 'newer'): void {
        if (this.waitsForMove(direction)) this.quietPages = { ...this.quietPages, [direction]: 0 };
    }
    trouble = $state(false);
    loading = $state(false);
    restoring = $state(false);
    restorationFailed = $state(false);
    restorationOutcome = $state<RestorationOutcome>('idle');
    restorationAnchor = $state.raw<ViewReaderAnchor | null>(null);
    restorationAttempt = $state(0);
    private restorationOperation = 0;
    private restorationOwner: AbortController | null = null;
    failTextRestoration(key: string, unavailable = false): void {
        if (this.disposed || this.restorationAnchor?.key !== key) return;
        this.restorationOperation++;
        this.cancelRestorationRequests();
        this.restorationOutcome = unavailable ? 'unavailable' : 'failed';
        this.restorationFailed = !unavailable;
        this.restoring = false;
        this.loading = false;
        this.changed();
    }
    textBodyReady(key: string, pieces: readonly { piece: string }[]): void {
        const anchor = this.restorationAnchor;
        if (anchor?.key === key && anchor.content && pieces[anchor.content.pieceIndex]?.piece !== 'text') {
            this.failTextRestoration(key, true);
        }
    }
    settleTextRestoration(): void {
        if (this.restorationOutcome !== 'pending') return;
        this.restorationOutcome = 'idle';
        this.restorationFailed = false;
        this.changed();
    }
    cancelRestoration(): void {
        if (!this.restorationAnchor && !this.restoring && !this.restorationFailed) return;
        this.cancelRestorationRequests();
        this.restorationOperation++;
        this.restoring = false;
        this.restorationFailed = false;
        this.restorationOutcome = 'idle';
        this.restorationAnchor = null;
        this.initialAnchor = null;
        this.changed();
    }
    entryPhase = $state<'idle' | 'loading' | 'placing' | 'error' | 'complete'>('idle');
    private resuming = false;
    keptWindowRefused = $state(false);
    caughtUpThroughSequence = 0;
    private receivedSnapshot = false;
    private initialLiveOutput: ConversationViewStatus['live_output'] = null;
    liveOutputIsArrival(reference: ViewBodyReference, replacingBody: boolean): boolean {
        const initial = this.initialLiveOutput;
        const output = this.status?.live_output;
        return !initial?.byte_count || !output || initial.runtime_epoch !== output.runtime_epoch
            || initial.turn_key !== output.turn_key || initial.reference.version !== reference.version
            || replacingBody && initial.reference.byte_count !== reference.byte_count;
    }
    private rangeTimer: ReturnType<typeof setTimeout> | null = null;
    revision = $state(0);
    private expandedRevision = $state(0);
    private source: { close(): void } | null = null;
    private releaseSource: () => void = () => { };
    private abort = new AbortController();
    private generation = 0;
    /**
     * Keep the held history on screen during a re-read and swap it in one write, or an unfinished
     * re-read leaves an empty conversation.
     */
    private rereadHistory(): void {
        this.discardedBodies++;
        this.cancelPages();
        this.pageQueue = Promise.resolve();
        this.coverage = 0;
        this.newestReadWitness = undefined;
        this.wholeHistoryIsSuspect = true;
        this.revision++;
    }
    private wholeHistoryIsSuspect = false;
    discardedBodies = $state(0);
    private retry: ReturnType<typeof setTimeout> | null = null;
    private disposed = false;
    private reconnecting: Promise<void> | null = null;
    private requests = new Map<string, { operation: Promise<boolean>; abort: AbortController; scope: ViewHistoryScope; cursor: ViewPageCursor | null; direction: 'older' | 'newer'; replace: boolean; owner: ViewPageRequestOwner | null }>();
    private pageQueue: Promise<void> = Promise.resolve();
    private tailTrouble = false;
    private failedPageReads = new Set<string>();
    private pendingLatest: { owner: ViewPageRequestOwner; finish: (admitted: boolean) => void } | null = null;
    private updateTrouble(): void { this.trouble = this.tailTrouble || this.failedPageReads.size > 0; }
    private wakeLatest(): void {
        const pending = this.pendingLatest;
        if (!pending) return;
        if (this.disposed || pending.owner.signal.aborted || !pending.owner.isCurrent()) {
            pending.finish(false);
            return;
        }
        const held = this.requests.get(scopeKey(timeline));
        if (held && (held.cursor !== null || held.direction !== 'older' || !held.replace)) return;
        if (!held && this.requests.size >= 20) return;
        this.pendingLatest = null;
        void this.load(timeline, null, 'older', true, pending.owner).then(pending.finish);
    }
    loadLatest(owner: ViewPageRequestOwner): Promise<boolean> {
        this.pendingLatest?.finish(false);
        if (this.disposed || owner.signal.aborted || !owner.isCurrent()) return Promise.resolve(false);
        return new Promise(resolve => {
            let settled = false;
            const pending = { owner, finish: (admitted: boolean) => {
                if (settled) return;
                settled = true;
                owner.signal.removeEventListener('abort', cancel);
                if (this.pendingLatest === pending) this.pendingLatest = null;
                resolve(admitted && !owner.signal.aborted && owner.isCurrent());
            } };
            const cancel = () => pending.finish(false);
            owner.signal.addEventListener('abort', cancel, { once: true });
            this.pendingLatest = pending;
            this.wakeLatest();
        });
    }
    /**
     * Each history read closes the live stream first, on purpose. A live writer would otherwise
     * starve history reads.
     */
    private pauseTail(): void {
        if (this.rangeTimer !== null) clearTimeout(this.rangeTimer);
        this.rangeTimer = null;
        this.generation++;
        this.releaseSource();
        this.source = null;
        this.reconnecting = null;
        if (this.retry !== null) clearTimeout(this.retry);
        this.retry = null;
    }
    private cancelPages(): void {
        this.pendingLatest?.finish(false);
        for (const request of this.requests.values()) request.abort.abort();
        this.requests.clear();
    }
    private cancelRestorationRequests(): void {
        this.restorationOwner?.abort();
        this.restorationOwner = null;
        this.wakeLatest();
    }
    constructor(readonly id: string, readonly lens: ConversationViewLens, readonly transcript: boolean, private changed: (frame?: "first" | "update") => void = () => { }, private initialAnchor: ViewReaderAnchor | null = null, private expanded = new Set<string>(), readonly openTools = new SvelteSet<string>(), useKept = true) {
        this.restoring = transcript && initialAnchor !== null && !initialAnchor.following;
        this.restorationAnchor = this.restoring ? initialAnchor ? copyViewReaderAnchor(initialAnchor) : null : null;
        this.restorationOutcome = this.restoring ? 'pending' : 'idle';
        if (transcript && !this.restoring) this.entryPhase = 'loading';
        const held = useKept && transcript && !this.restoring ? keptConversation(id, lens) : null;
        if (held) {
            this.pages = [held.timeline];
            this.status = held.status;
            this.coverage = held.coverage;
            this.safeReadThroughSequence = held.safeReadThroughSequence;
            this.newestReadWitness = held.newestReadWitness;
            this.receivedSnapshot = true;
            this.initialLiveOutput = held.status.live_output;
            this.entryPhase = 'placing';
            this.resuming = true;
            this.caughtUpThroughSequence = Number.MAX_SAFE_INTEGER;
        }
    }
    private resumed(status: ConversationViewStatus, through: number): void {
        if (!this.resuming) return;
        this.resuming = false;
        this.caughtUpThroughSequence = through;
        this.initialLiveOutput = status.live_output;
    }
    private refuseKeptWindow(source: { close(): void }): void {
        this.resuming = false;
        forgetKeptConversation(this.id, this.lens);
        source.close();
        this.source = null;
        this.loading = false;
        this.keptWindowRefused = true;
        this.changed();
    }
    private keep(): void {
        const timelinePage = this.pages.find(page => page.scope.kind === 'timeline');
        if (!this.transcript || !this.receivedSnapshot || this.wholeHistoryIsSuspect || this.restoring || this.status === null
            || this.tailTrouble || this.resuming || this.keptWindowRefused || this.coverage === 0 || !timelinePage || timelinePage.newer !== null
            || this.newestReadWitness === undefined) return;
        keepConversation(this.id, this.lens, { timeline: timelinePage, status: this.status, coverage: this.coverage,
            safeReadThroughSequence: this.safeReadThroughSequence, newestReadWitness: this.newestReadWitness });
    }
    private async restoreAnchor(): Promise<void> {
        if (!this.restoring || !this.initialAnchor || this.disposed) return;
        const anchor = this.restorationAnchor ?? this.initialAnchor;
        const operation = ++this.restorationOperation;
        this.restorationOwner?.abort();
        const controller = new AbortController();
        this.restorationOwner = controller;
        const active = () => !this.disposed && !controller.signal.aborted && operation === this.restorationOperation && this.restorationAnchor === anchor;
        const owner: ViewPageRequestOwner = { kind: 'restoration', signal: controller.signal, isCurrent: active };
        let page = this.pages.find(page => page.scope.kind === 'timeline');
        if (!page?.items.some(item => item.key === anchor.key)) {
            const cursor: ViewPageCursor = { projection_version: VIEW_PROJECTION_VERSION, lens: this.lens, scope: timeline,
                order: { ...anchor.order, slot: anchor.order.slot + 1 } };
            if (!await this.load(timeline, cursor, 'older', true, owner)) {
                if (active()) this.failRestoration();
                return;
            }
            if (!active()) return;
            page = this.pages.find(page => page.scope.kind === 'timeline');
        }
        if (!active()) return;
        if (page?.newer && !await this.load(timeline, page.newer, 'newer', false, owner)) {
            if (active()) this.failRestoration();
            return;
        }
        if (!active()) return;
        if (!this.pages.some(page => page.items.some(item => item.key === anchor.key))) {
            this.failTextRestoration(anchor.key, true);
            return;
        }
        this.restoring = false;
        this.restorationFailed = false;
        this.changed();
        if (this.source === null) void this.connect().catch(() => undefined);
    }
    private failRestoration(): void {
        if (this.disposed) return;
        if (this.restorationAnchor) this.failTextRestoration(this.restorationAnchor.key);
        this.changed();
    }
    retryRestoration(): void {
        if (!this.restorationAnchor || this.restorationOutcome === 'unavailable') return;
        this.restorationOperation++;
        this.restorationAttempt++;
        this.restorationFailed = false;
        this.restorationOutcome = 'pending';
        this.restoring = true;
        this.cancelRestorationRequests();
        void this.restoreAnchor();
    }
    finishEntry(): void {
        if (this.entryPhase !== 'placing') return;
        this.entryPhase = 'complete';
        this.changed();
    }
    private url(suffix: string, query: Record<string, string> = {}): string {
        const search = new URLSearchParams({ lens: this.lens, manager_links: 'true', ...query });
        return `/api/conversation/conversations/${encodeURIComponent(this.id)}/view${suffix}?${search}`;
    }
    private async get<T>(suffix: string, query: Record<string, string> = {}, signal = this.abort.signal): Promise<T> {
        const response = await clientFetch(this.url(suffix, query), { signal });
        if (!response.ok)
            throw new Error(`Conversation view: ${response.status}`);
        return await response.json() as T;
    }
    private checkPage(page: ConversationViewPage): void {
        if (page.conversation_id !== this.id || page.lens !== this.lens || page.protocol_version !== VIEW_PROTOCOL_VERSION || page.projection_version !== VIEW_PROJECTION_VERSION || page.items.length > HISTORY_PAGE_ITEMS || page.body_bytes > HISTORY_PAGE_BODY_BYTES)
            throw new Error('Conversation view version or bounds changed');
    }
    /**
     * A snapshot is the truth only for its own range; reading it as the whole timeline discards
     * scrolled-back history.
     */
    private admitSnapshot(page: ConversationViewPage): void {
        // A page that names nothing older and nothing newer is the whole scope, so it
        // is the truth about all of it, including what it leaves out.
        if (page.older === null && page.newer === null) {
            this.accept(page, true);
            return;
        }
        const first = page.items[0]?.order;
        const last = page.items.at(-1)?.order;
        if (first !== undefined && last !== undefined) {
            const key = scopeKey(page.scope);
            const covered = (order: { sequence: number; slot: number }): boolean =>
                (order.sequence > first.sequence || (order.sequence === first.sequence && order.slot >= first.slot))
                && (order.sequence < last.sequence || (order.sequence === last.sequence && order.slot <= last.slot));
            this.pages = this.pages.map(held => scopeKey(held.scope) === key
                ? { ...held, items: held.items.filter(item => !covered(item.order)) }
                : held);
        }
        this.accept(page, false);
    }
    private noteStatus(status: ConversationViewStatus): void {
        if (status.diagnostics_expired && this.status?.diagnostics_expired !== true) this.discardedBodies++;
        this.status = status;
    }
    private heldTimeline(): readonly ConversationViewItem[] {
        return this.pages.find(page => page.scope.kind === 'timeline')?.items ?? [];
    }
    private holdsVersion(item: ConversationViewItem): boolean {
        return this.heldTimeline().some(held => held.key === item.key && compareItems(held, item) === 0
            && held.changed_through_sequence === item.changed_through_sequence);
    }
    /**
     * Acquire read evidence from a whole newest slice only after retention has run; cursor
     * exhaustion proves no delivery.
     */
    private acquireReadWitness(page: ConversationViewPage, checkpoint: number, authoritativeEmpty: boolean): void {
        if (!this.transcript || page.scope.kind !== 'timeline' || page.newer !== null) return;
        // A fresh newest slice supersedes the old proof even when retention cannot
        // keep it. The previous edge cannot vouch for rows this read omitted.
        this.newestReadWitness = undefined;
        if (page.items.length === 0 && !authoritativeEmpty || !page.items.every(item => this.holdsVersion(item))) return;
        this.newestReadWitness = page.items.at(-1) ?? null;
        this.safeReadThroughSequence = Math.max(this.safeReadThroughSequence, checkpoint);
    }
    private retainReadWitness(): void {
        if (this.newestReadWitness !== undefined && (this.newestReadWitness === null
            ? this.heldTimeline().length !== 0 : !this.holdsVersion(this.newestReadWitness))) this.newestReadWitness = undefined;
    }
    private accept(page: ConversationViewPage, replace: boolean, direction: 'older' | 'newer' = 'older'): void {
        this.checkPage(page);
        if (page.scope.kind === 'timeline' && replace && page.newer !== null) this.newestReadWitness = undefined;
        const key = scopeKey(page.scope);
        const previous = this.pages.find(p => scopeKey(p.scope) === key);
        const map = new Map<string, ConversationViewItem>((replace ? [] : previous?.items ?? []).map(item => [item.key, item]));
        for (const item of page.items)
            map.set(item.key, item);
        const held: HeldPage = { scope: page.scope, items: [...map.values()].sort(compareItems), older: replace || direction === 'older' ? page.older : previous?.older ?? null, newer: replace || direction === 'newer' ? page.newer : previous?.newer ?? null };
        this.pages = [...this.pages.filter(p => scopeKey(p.scope) !== key), held];
        if (this.pages.length > 20) {
            const remove = this.pages.find(p => p.scope.kind !== "timeline" && scopeKey(p.scope) !== key);
            if (remove)
                this.pages = this.pages.filter(p => p !== remove);
        }
        this.trim(key, direction);
        this.revision++;
    }
    private trim(preferred: string, direction: 'older' | 'newer'): void {
        let pages = this.pages.map(p => ({ ...p, items: [...p.items] }));
        // A run of quiet turns draws one line, so it counts as one item. If each counted, the pages
        // of a long run could not fill the screen, and both edges would load in turn without end.
        const oneLine = (a?: ConversationViewItem, b?: ConversationViewItem) => this.lens !== 'full' && a?.kind === 'turn' && b?.kind === 'turn';
        let count = pages.reduce((sum, p) => sum + p.items.filter((item, i) => !oneLine(item, p.items[i + 1])).length, 0);
        let bytes = pages.reduce((sum, p) => sum + p.items.reduce((n, item) => n + itemBytes(item), 0), 0);
        while (count > READER_ITEMS || bytes > READER_BODY_BYTES) {
            const protectedKey = this.restorationAnchor?.key;
            const removable = pages.filter(p => p.items.length > 0 && !(p.items.length === 1 && p.items[0].key === protectedKey));
            const page = removable.find(p => scopeKey(p.scope) !== preferred) ?? removable[0];
            if (!page) {
                if (this.restorationAnchor) this.failTextRestoration(this.restorationAnchor.key, true);
                pages = []; break;
            }
            const targetIndex = page.items.findIndex(item => item.key === protectedKey);
            const removeEnd = targetIndex >= 0 ? targetIndex < page.items.length / 2 : scopeKey(page.scope) === preferred && direction === 'older';
            const removed = removeEnd ? page.items.pop() : page.items.shift();
            if (!removed)
                break;
            const edge = removeEnd ? page.items.at(-1) : page.items[0];
            if (!oneLine(removed, edge)) count--;
            bytes -= itemBytes(removed);
            if (edge) {
                const cursor: ViewPageCursor = { projection_version: VIEW_PROJECTION_VERSION, lens: this.lens, scope: page.scope, order: edge.order };
                if (removeEnd)
                    page.newer = cursor;
                else
                    page.older = cursor;
            }
        }
        this.pages = pages.filter(p => p.items.length > 0 || scopeKey(p.scope) === preferred);
        this.retainReadWitness();
    }
    async connect(): Promise<void> {
        if (this.disposed || this.requests.size > 0 || this.restoring && this.receivedSnapshot)
            return;
        if (this.reconnecting !== null)
            return this.reconnecting;
        const operation = this.open();
        this.reconnecting = operation;
        try {
            await operation;
        }
        finally {
            if (this.reconnecting === operation)
                this.reconnecting = null;
        }
    }
    private async open(): Promise<void> {
        while (!this.disposed && this.requests.size === 0) {
            if (await this.openStream() !== 'dropped') return;
        }
    }
    private openStream(): Promise<'dropped' | void> {
        this.releaseSource();
        this.source = null;
        if (this.retry !== null) {
            clearTimeout(this.retry);
            this.retry = null;
        }
        const generation = ++this.generation;
        this.loading = true;
        const query: Record<string, string> = { transcript: String(this.transcript), status_deltas: 'true' };
        if (this.coverage > 0) {
            query.after = String(this.coverage);
            query.ranges = JSON.stringify(this.pages.filter(p => p.items.length).map(p => ({ scope: p.scope, first: p.items[0]!.order, last: p.items.at(-1)!.order })));
        }
        return new Promise<'dropped' | void>((resolve, reject) => {
            let settled = false;
            // Only a full status from this subscription can seed its deltas.
            let base: ConversationViewStatus | null = null;
            const listeners = new Map<string, (data: unknown) => void>();
            let onLost: (loss: LiveLoss) => void = () => { };
            const source = {
                close: subscribeLive({ kind: 'conversation_view', conversationId: this.id, params: { lens: this.lens, manager_links: 'true', ...query } }, {
                    frame: (event, data) => listeners.get(event)?.(data),
                    lost: loss => onLost(loss),
                }),
                addEventListener: (name: string, listener: (data: unknown) => void) => { listeners.set(name, listener); },
            };
            this.source = source;
            const active = () => !this.disposed && generation === this.generation;
            const ready = () => {
                this.loading = false;
                this.tailTrouble = false;
                this.updateTrouble();
                // Only live frames carry this flag, and a resumed subscription can start with
                // changes.
                this.changed(settled ? "update" : "first");
                if (!settled) {
                    settled = true;
                    resolve();
                }
            };
            const fail = (error: unknown) => { if (!active())
                return; source.close(); this.source = null; this.loading = false; this.tailTrouble = true; this.updateTrouble();
                if (this.entryPhase === 'loading') this.entryPhase = 'error';
                if (this.status) this.status = { ...this.status, authority: 'unknown', activity: null, turn_running: null, pending_permission: null, pending_user_input: null, live_output: null, live_tool_key: null, live_tool_progress: null };
                this.changed();
                if (!settled) {
                settled = true;
                reject(error);
            } this.retry = setTimeout(() => { this.retry = null; void this.connect().catch(() => undefined); }, LIVE_FEED_RETRY_MS); };
            source.addEventListener('snapshot', async (data) => {
                if (!active())
                    return;
                try {
                    const value = data as ConversationViewSnapshot;
                    this.checkPage(value.page);
                    if (this.wholeHistoryIsSuspect) {
                        this.wholeHistoryIsSuspect = false;
                        this.pages = [];
                    }
                    this.admitSnapshot(value.page);
                    this.acquireReadWitness(value.page, value.coverage.through_sequence, true);
                    if (!this.receivedSnapshot) {
                        this.receivedSnapshot = true;
                        this.initialLiveOutput = value.status.live_output;
                    }
                    base = value.status;
                    this.noteStatus(value.status);
                    this.coverage = value.coverage.through_sequence;
                    if (this.restoring) await this.restoreAnchor();
                    if (this.entryPhase === 'loading' || this.entryPhase === 'error') this.entryPhase = 'placing';
                    ready();
                }
                catch (error) {
                    fail(error);
                }
            });
            source.addEventListener('changes', (data) => {
                if (!active())
                    return;
                try {
                    const frame = data as ViewTailChanges | ViewTailDelta;
                    let value: ViewTailChanges;
                    if ('status_delta' in frame) {
                        if (!base) throw new Error('Missing conversation status');
                        value = { ...frame, status: { ...base, ...frame.status_delta } };
                    } else value = frame;
                    if (value.conversation_id !== this.id || value.lens !== this.lens || value.from_sequence !== this.coverage || value.upserts.length > 128)
                        throw new Error('Conversation view gap');
                    const epochChanged = this.status !== null && this.status.runtime_epoch !== value.status.runtime_epoch;
                    if (epochChanged && this.resuming) {
                        this.refuseKeptWindow(source);
                        if (!settled) { settled = true; resolve(); }
                        return;
                    }
                    if (epochChanged) {
                        this.rereadHistory();
                        source.close();
                        this.source = null;
                        this.retry = setTimeout(() => { this.retry = null; void this.connect().catch(() => undefined); }, 0);
                        if (!settled) {
                            settled = true;
                            resolve();
                        }
                        return;
                    }
                    this.resumed(value.status, value.coverage.through_sequence);
                    const hadReadWitness = this.newestReadWitness !== undefined;
                    const prevSafeRead = this.safeReadThroughSequence;
                    const stoppedChanged = this.status?.stopped_without_ending !== value.status.stopped_without_ending;
                    base = value.status;
                    this.noteStatus(value.status);
                    this.coverage = value.coverage.through_sequence;
                    const pagesChanged = this.transcript && (value.upserts.length > 0 || value.removed_keys.length > 0 || value.scope_changes.some(change => change.removed_keys.length > 0) || stoppedChanged);
                    if (pagesChanged) {
                        const updates = new Map(value.upserts.map(item => [item.key, item]));
                        this.pages = this.pages.map(page => {
                            const membership = value.scope_changes.find(change => scopeKey(change.scope) === scopeKey(page.scope));
                            const removed = new Set([...value.removed_keys, ...membership?.removed_keys ?? []]);
                            const map = new Map(page.items.filter(item => !removed.has(item.key)).map(item => [item.key, item]));
                            for (const key of membership?.item_keys ?? []) {
                                const item = updates.get(key);
                                if (!item) continue;
                                // A historical window must not jump to the newest timeline.
                                if (map.has(key) || page.newer === null || (item.order.sequence >= (page.items[0]?.order.sequence ?? 0) && item.order.sequence <= (page.items.at(-1)?.order.sequence ?? 0))) map.set(key, item);
                            }
                            return { ...page, items: [...map.values()].sort(compareItems) };
                        });
                        if (stoppedChanged && value.status.rest.latest_turn) {
                            const latest = value.status.rest.latest_turn;
                            this.pages = this.pages.map(page => ({ ...page, items: page.items.map(item => item.key === latest.key ? latest : item) }));
                        }
                        if (this.newestReadWitness !== undefined) {
                            const expectedEdge = this.newestReadWitness === null ? null
                                : updates.get(this.newestReadWitness.key) ?? this.newestReadWitness;
                            this.newestReadWitness = expectedEdge === null || this.holdsVersion(expectedEdge)
                                ? this.heldTimeline().at(-1) ?? null : undefined;
                        }
                        this.trim(scopeKey(timeline), 'newer');
                        if (this.restorationAnchor && !this.pages.some(page => page.items.some(item => item.key === this.restorationAnchor?.key))) {
                            const removed = [...value.removed_keys, ...value.scope_changes.flatMap(scope => scope.removed_keys)];
                            if (removed.includes(this.restorationAnchor.key)) this.failTextRestoration(this.restorationAnchor.key, true);
                        }
                        if (stoppedChanged) {
                            // A runtime stop has no durable row to change pending ask bodies, so
                            // held windows are re-read.
                            for (const page of this.pages) {
                                const last = page.items.at(-1);
                                const cursor: ViewPageCursor | null = page.newer && last ? { projection_version: VIEW_PROJECTION_VERSION, lens: this.lens, scope: page.scope, order: { sequence: last.order.sequence, slot: last.order.slot + 1 } } : null;
                                void this.load(page.scope, cursor, 'older', true);
                            }
                        }
                        for (const scope of value.invalidated_scopes) {
                            if (this.pages.some(p => scopeKey(p.scope) === scopeKey(scope)))
                                void this.load(scope, null, 'older', true);
                        }
                    }
                    const timelineMembers = value.scope_changes.find(change => change.scope.kind === 'timeline')?.item_keys ?? [];
                    if (!timelineMembers.every(key => {
                        const item = value.upserts.find(item => item.key === key);
                        return item !== undefined && this.holdsVersion(item);
                    })) this.newestReadWitness = undefined;
                    if (value.invalidated_scopes.some(scope => scope.kind === 'timeline')) this.newestReadWitness = undefined;
                    if (this.transcript && this.newestReadWitness !== undefined)
                        this.safeReadThroughSequence = Math.max(this.safeReadThroughSequence, value.coverage.through_sequence);
                    if (this.transcript && hadReadWitness && this.newestReadWitness === undefined
                        && this.pages.find(page => page.scope.kind === 'timeline')?.newer === null)
                        void this.load(timeline, null, 'older', true);
                    if (pagesChanged || value.invalidated_scopes.length > 0 || this.safeReadThroughSequence !== prevSafeRead) {
                        this.revision++;
                    }
                    ready();
                }
                catch (error) {
                    if (this.resuming) {
                        this.refuseKeptWindow(source);
                        if (!settled) { settled = true; resolve(); }
                        return;
                    }
                    this.rereadHistory();
                    fail(error);
                }
            });
            source.addEventListener('reset', () => {
                if (!active()) return;
                if (this.resuming) {
                    this.refuseKeptWindow(source);
                    if (!settled) { settled = true; resolve(); }
                    return;
                }
                this.rereadHistory(); fail(new Error('Conversation view reset'));
            });
            onLost = (loss) => {
                if (!active() || this.source !== source) return;
                source.close();
                this.source = null;
                // A dropped socket is reported by the connection card, so subscribe again at
                // once; the subscribe goes out when the next socket is ready.
                if (loss === 'dropped') {
                    if (this.status) this.status = { ...this.status, authority: 'unknown', activity: null, turn_running: null, pending_permission: null, pending_user_input: null, live_output: null, live_tool_key: null, live_tool_progress: null };
                    this.changed();
                    if (!settled) {
                        settled = true;
                        resolve('dropped');
                    }
                    else void this.connect().catch(() => undefined);
                    return;
                }
                fail(new Error('Conversation disconnected'));
            };
            const abort = () => { source.close(); if (!settled) {
                settled = true;
                resolve();
            } };
            this.abort.signal.addEventListener('abort', abort, { once: true });
            this.releaseSource = () => { this.abort.signal.removeEventListener('abort', abort); abort(); };
        });
    }
    async load(scope: ViewHistoryScope = timeline, cursor: ViewPageCursor | null = null, direction: 'older' | 'newer' = 'older', replace = false, owner: ViewPageRequestOwner | null = null): Promise<boolean> {
        if (this.disposed || owner && (owner.signal.aborted || !owner.isCurrent())) return false;
        const key = scopeKey(scope);
        const failureKey = `${key}:${cursor === null ? 'newest' : 'history'}`;
        const pending = this.requests.get(key);
        if (pending) {
            if (sameScope(pending.scope, scope) && sameCursor(pending.cursor, cursor) && pending.direction === direction && pending.replace === replace) {
                // Once ordinary demand shares a read, a restoration failure must not cancel it,
                // even if restoration requested it first.
                if (owner === null) pending.owner = null;
                return this.ownedResult(pending.operation, owner);
            }
            if (!replace) return false;
            pending.abort.abort();
        }
        // Replacement must reserve the existing scope slot synchronously, even at capacity, or
        // requests race.
        if (!pending && this.requests.size >= 20) return false;
        const controller = new AbortController();
        const request = { operation: Promise.resolve(false), abort: controller, scope, cursor, direction, replace, owner };
        const active = () => !this.disposed && !controller.signal.aborted && this.requests.get(key) === request
            && (request.owner === null || !request.owner.signal.aborted && request.owner.isCurrent());
        const cancelOwner = () => {
            if (request.owner !== owner || owner === null) return;
            controller.abort();
            if (this.requests.get(key) === request) this.requests.delete(key);
            this.wakeLatest();
        };
        owner?.signal.addEventListener('abort', cancelOwner, { once: true });
        const operation = this.pageQueue.then(async () => {
            if (!active()) {
                owner?.signal.removeEventListener('abort', cancelOwner);
                if (this.requests.get(key) === request) this.requests.delete(key);
                this.wakeLatest();
                return false;
            }
            // Stop source admission before reading a page. Coverage stays unchanged. The
            // reconnect replays writes during this read for every retained scope, including
            // the newly admitted page. A live writer therefore cannot starve history reads.
            this.pauseTail();
            const readCheckpoint = this.coverage;
            let stopAbort = () => {};
            try {
                // Abort must free its queue slot even if the transport never settles, or the
                // queue jams.
                const canceled = new Promise<null>(resolve => {
                    const onAbort = () => resolve(null);
                    controller.signal.addEventListener('abort', onAbort, {once:true});
                    stopAbort = () => controller.signal.removeEventListener('abort', onAbort);
                });
                const page = await Promise.race([this.get<ConversationViewPage>('/pages', { scope: JSON.stringify(scope), ...(cursor ? { cursor: JSON.stringify(cursor) } : {}), direction }, controller.signal), canceled]);
                if (page === null) return false;
                if (!active()) return false;
                if (!sameScope(page.scope, scope)) throw new Error('Conversation view scope changed');
                this.accept(page, replace || cursor === null, direction);
                if (scope.kind === 'timeline') {
                    this.failedHistory = null;
                    const quiet = this.lens !== 'full' && page.items.every(item => item.kind === 'turn');
                    this.quietPages = replace || cursor === null ? { older: 0, newer: 0 }
                        : { ...this.quietPages, [direction]: quiet ? this.quietPages[direction] + 1 : 0 };
                }
                this.failedPageReads.delete(failureKey);
                this.updateTrouble();
                this.acquireReadWitness(page, readCheckpoint, cursor === null);
                this.changed();
                return true;
            }
            catch {
                if (active()) { if (scope.kind === 'timeline' && cursor !== null) this.failedHistory = direction; this.failedPageReads.add(failureKey); this.updateTrouble(); this.changed(); }
                return false;
            }
            finally {
                stopAbort();
                owner?.signal.removeEventListener('abort', cancelOwner);
                if (this.requests.get(key) === request) this.requests.delete(key);
                this.wakeLatest();
                if (!this.disposed) {
                    if (this.rangeTimer !== null) clearTimeout(this.rangeTimer);
                    this.rangeTimer = setTimeout(() => { this.rangeTimer = null; void this.connect().catch(() => undefined); }, 0);
                }
            }
        });
        request.operation = operation;
        this.requests.set(key, request);
        this.pageQueue = operation.then(() => undefined, () => undefined);
        return this.ownedResult(operation, owner);
    }
    private ownedResult(operation: Promise<boolean>, owner: ViewPageRequestOwner | null): Promise<boolean> {
        if (owner === null) return operation;
        return new Promise(resolve => {
            const finish = (admitted: boolean) => {
                owner.signal.removeEventListener('abort', canceled);
                resolve(admitted && !owner.signal.aborted && owner.isCurrent());
            };
            const canceled = () => finish(false);
            if (owner.signal.aborted) { finish(false); return; }
            owner.signal.addEventListener('abort', canceled, { once: true });
            void operation.then(finish);
        });
    }
    async expand(scope: ViewHistoryScope, open: boolean): Promise<void> {
        const key = scopeKey(scope);
        if (open) {
            this.expanded.add(key);
            while (this.expanded.size > 300)
                this.expanded.delete(this.expanded.values().next().value!);
            this.expandedRevision++;
            await this.load(scope);
        }
        else {
            this.expanded.delete(key);
            this.requests.get(key)?.abort.abort();
            this.requests.delete(key);
            this.wakeLatest();
            this.pages = this.pages.filter(p => scopeKey(p.scope) !== key);
            this.expandedRevision++;
            this.revision++;
        }
    }
    isExpanded(scope: ViewHistoryScope): boolean { void this.expandedRevision; return this.expanded.has(scopeKey(scope)); }
    async body(reference: ViewBodyReference, signal: AbortSignal): Promise<string> {
        const response = await clientFetch(this.url('/body/content', { reference: JSON.stringify(reference) }), { signal });
        if (!response.ok) {
            if (isDiagnosticExpiry(await response.text())) throw new DiagnosticExpiredError();
            throw new Error(`Conversation body: ${response.status}`);
        }
        if (!response.body) throw new Error(`Conversation body: ${response.status}`);
        const stream = response.body.getReader();
        const decoder = new TextDecoder('utf-8', { fatal: true });
        const chunks: string[] = [];
        let bytes = 0;
        try {
            while (true) {
                const next = await stream.read();
                if (next.done)
                    break;
                bytes += next.value.byteLength;
                if (bytes > reference.byte_count)
                    throw new Error('Conversation body length changed');
                chunks.push(decoder.decode(next.value, { stream: true }));
            }
            chunks.push(decoder.decode());
            if (bytes !== reference.byte_count)
                throw new Error('Conversation body is incomplete');
            return chunks.join('');
        }
        finally {
            await stream.cancel().catch(() => undefined);
            stream.releaseLock();
        }
    }
    async receipts(ids: readonly string[]): Promise<ViewMessageReceipts> { return readMessageReceipts(this.id, ids, this.abort.signal); }
    close(): void { if (!this.disposed) this.keep(); this.restorationOperation++; this.disposed = true; this.generation++; this.releaseSource(); this.source = null; this.abort.abort(); this.cancelPages(); if (this.retry !== null)
        clearTimeout(this.retry); this.retry = null; this.pages = []; this.status = null; this.requests.clear(); if (this.rangeTimer !== null)
        clearTimeout(this.rangeTimer); this.rangeTimer = null; }
}

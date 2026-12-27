import type { MarkdownPresentation, MarkdownTargetDemand, MarkdownTargetState } from '../../markdown/presentationContracts';
import type { ConversationContentLocation } from './anchorContracts';

export const conversationTextPresentations = Symbol('conversation direct text presentations');
export class TextPresentationRegistry {
  /** One text piece can stand on the screen as several words parts, with media between them. */
  private rows = new Map<string, Map<number, Set<{ host: HTMLElement; presentation: MarkdownPresentation }>>>();
  constructor(private changed: () => void) {}
  register(key: string, piece: number, host: HTMLElement, presentation: MarkdownPresentation): () => void {
    let row = this.rows.get(key);
    if (!row) { row = new Map(); this.rows.set(key, row); }
    const entry = { host, presentation };
    const parts = row.get(piece) ?? new Set();
    parts.add(entry);
    row.set(piece, parts);
    this.changed();
    return () => { if (parts.delete(entry)) { if (!parts.size) row.delete(piece); if (!row.size) this.rows.delete(key); this.changed(); } };
  }
  capture(key: string, viewport: DOMRectReadOnly): ConversationContentLocation | undefined {
    const candidates = [...this.rows.get(key)?.entries() ?? []].flatMap(([pieceIndex, parts]) => [...parts].flatMap(entry => {
      if (!entry.host.isConnected) return [];
      const captured = entry.presentation.capture(viewport);
      return captured ? [{ pieceIndex, captured }] : [];
    })).sort((a, b) => a.captured.rect.top - b.captured.rect.top);
    const first = candidates[0];
    return first ? Object.freeze({ pieceIndex: first.pieceIndex, text: first.captured.location, lineOffset: first.captured.rect.top - viewport.top }) : undefined;
  }
  demand(key: string, location: ConversationContentLocation): MarkdownTargetDemand | null {
    const demands = this.parts(key, location).map(entry => entry.presentation.demand(location.text));
    if (demands.length < 2) return demands[0] ?? null;
    return {
      read: () => partWithText(demands.map(demand => demand.read())),
      subscribe(changed) {
        const stops = demands.map(demand => demand.subscribe(changed));
        return () => stops.forEach(stop => stop());
      },
      release: () => demands.forEach(demand => demand.release())
    };
  }
  measure(key: string, location: ConversationContentLocation): MarkdownTargetState {
    return partWithText(this.parts(key, location).map(entry => entry.presentation.measure(location.text)));
  }
  private parts(key: string, location: ConversationContentLocation) {
    return [...this.rows.get(key)?.get(location.pieceIndex) ?? []];
  }
}

/** The saved text is in one part only, so the other parts answer that their text is different. */
function partWithText(states: MarkdownTargetState[]): MarkdownTargetState {
  return states.find(state => state.kind !== 'unavailable' && state.kind !== 'pending')
    ?? states.find(state => state.kind === 'unavailable' && state.reason !== 'source-changed')
    ?? states.find(state => state.kind === 'pending')
    ?? states[0] ?? { kind: 'pending' };
}

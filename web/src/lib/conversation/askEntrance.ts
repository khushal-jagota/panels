export const DOCKED_PERMISSION = Symbol("permission shown above the message box");

export interface AskEntranceContext {
  source: object | null;
  ready: boolean;
  visible: boolean;
  mode: string | null;
  requestKey: string | null;
}
/**
 * A replacement reader starts with no status, so asks use the replaced reader's last status until
 * the new one reports or its stream fails.
 */
export function statusForAsks<S>(
  reader: { id: string; status: S | null; trouble: boolean } | null,
  replaced: { id: string; status: S | null } | null
): S | null {
  if (reader === null) return null;
  if (reader.status !== null || reader.trouble) return reader.status;
  return replaced?.id === reader.id ? replaced.status : null;
}

export class AskEntranceTracker {
  private previous: AskEntranceContext | null = null;
  private animate = false;

  update(current: AskEntranceContext): boolean {
    const previous = this.previous;
    const continuous = previous !== null && previous.ready && current.ready
      && previous.visible && current.visible && previous.source === current.source
      && previous.mode === current.mode;
    if (!continuous || current.requestKey === null) this.animate = false;
    else if (current.requestKey !== previous.requestKey) this.animate = true;
    this.previous = current;
    return this.animate;
  }
}

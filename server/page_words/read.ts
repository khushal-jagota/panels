import type { ReadAccess, ReadSql } from '../core/database/contracts.ts';
import type { LiveFrame, LiveOpener } from '../live_updates/contracts.ts';
import { pump_frames } from '../live_updates/frames.ts';
import { HttpError } from '../core/http/errors.ts';
import type { PageDocument } from '../shared/page_blocks/index.ts';
import type { Viewer } from '../things/index.ts';
import type { PageText, PageWordsFrames } from './contracts.ts';
import { page_at, saves_after } from './saves.ts';

/** Each page shows to everyone who can open this home. Pages for some people only start here. */
const can_see = (_sql: ReadSql, _viewer: Viewer, _page: string): boolean => true;

/** Null if this viewer cannot see the page, or if it never stood at this place. */
export function read_page(
  sql: ReadSql,
  viewer: Viewer,
  page: string,
  place?: string,
): PageText | null {
  const found = can_see(sql, viewer, page) ? page_at(sql, page, place) : null;
  return found && { place: found.place, document: found.doc.toJSON() as PageDocument };
}

const frame = <Name extends keyof PageWordsFrames>(
  event: Name,
  data: PageWordsFrames[Name],
): LiveFrame => ({ event, data: JSON.stringify(data) });

/**
 * The live subscription `page_words` of a `page`. A window that has the text names its `place`. One
 * that needs the text of an older place, for its unsent steps, names it in `from`.
 */
export function open_live_page(parts: {
  readonly database: Pick<ReadAccess, 'read'>;
  readonly changes: { subscribe(callback: () => void): () => void };
}): LiveOpener {
  return ({ params, who }, sink) => {
    const { page } = params;
    if (!page) throw new HttpError(422, 'page is missing');
    const { from } = params;
    let place = params.place;
    const next = (sql: ReadSql): LiveFrame | null => {
      if (!can_see(sql, who, page)) throw new HttpError(404, 'This page is not there');
      const saves = place === undefined ? null : saves_after(sql, page, place);
      if (saves) {
        place = saves.at(-1)?.id ?? place;
        return saves.length > 0 ? frame('saves', saves) : null;
      }
      const text =
        (from === undefined ? null : read_page(sql, who, page, from)) ?? read_page(sql, who, page)!;
      place = text.place;
      return frame('page', text);
    };
    // The first read is here, so that the subscribe fails if the viewer cannot see the page.
    let first = parts.database.read(next);
    let is_open = true;
    let changed = from !== undefined;
    let wake = () => {};
    const stop_listening = parts.changes.subscribe(() => {
      changed = true;
      wake();
    });
    const close = () => {
      is_open = false;
      stop_listening();
      wake();
    };
    async function* frames(): AsyncGenerator<LiveFrame> {
      if (first) yield first;
      first = null;
      while (is_open) {
        if (!changed) await new Promise<void>((resolve) => (wake = resolve));
        changed = false;
        const found = is_open ? parts.database.read(next) : null;
        if (found) yield found;
      }
    }
    return pump_frames(frames(), close, sink);
  };
}

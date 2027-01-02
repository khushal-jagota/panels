import { createHash } from 'node:crypto';
import type { FastifyRequest } from 'fastify';
import { pending_review_ask_revisions } from '../connections/waiting.ts';
import type { ReadSql } from '../core/database/contracts.ts';
import { NavigationUnavailable } from '../navigation/logic/errors.ts';
import { ORDERING_GENERATION } from '../navigation/logic/json.ts';
import { continuity } from '../navigation/views/read.ts';
import { read_review_queue } from '../navigation/views/review_cards.ts';
import type { ResourceProvider, ResourceSnapshot } from '../resource_versions/contracts.ts';
import { content_snapshot } from '../resource_versions/content.ts';
import { read_review_skips } from './data.ts';

/**
 * Sound revision token for `/api/review/queue` derived from every underlying source that
 * `read_review_queue` reads, without materializing or serializing the queue entries.
 */
function review_queue_revision(sql: ReadSql): string {
  try {
    const source = continuity(sql);
    const singletons = sql.get<{
      installation_id: string | null;
      installation_scope: string | null;
      chief_recap: string | null;
      working_text: string | null;
      waiting_claims: string | null;
    }>(
      `SELECT
        (SELECT installation_id FROM navigation_signal_installation WHERE singleton=1) AS installation_id,
        (SELECT scope FROM navigation_signal_installation WHERE singleton=1) AS installation_scope,
        (SELECT recap FROM managers WHERE id='chief') AS chief_recap,
        (SELECT saved FROM working_text LIMIT 1) AS working_text,
        (SELECT claims || ':' || newest || ':' || waiting_since || ':' || (newest<=skipped_through)
         FROM waiting_claims WHERE claims>0 LIMIT 1) AS waiting_claims`,
    );
    const skips = sql.all<{
      entry_kind: string;
      entry_id: string;
      marks_json: string;
      skipped_at_ms: number;
      whole: number;
    }>(
      'SELECT entry_kind,entry_id,marks_json,skipped_at_ms,whole FROM review_skips ORDER BY entry_kind,entry_id',
    );
    const places = sql.all<{
      entry_kind: string;
      entry_id: string;
      place: number;
      skipped: number;
      proposal_id: number | null;
      placed_at_ms: number;
    }>(
      'SELECT entry_kind,entry_id,place,skipped,proposal_id,placed_at_ms FROM review_places ORDER BY entry_kind,entry_id',
    );
    const { cards: pendingCards, requests: pendingRequests } = pending_review_ask_revisions(sql);
    return createHash('sha256')
      .update(
        JSON.stringify([
          source.epoch,
          source.revision,
          ORDERING_GENERATION,
          singletons,
          skips,
          places,
          pendingCards,
          pendingRequests,
        ]),
      )
      .digest('hex');
  } catch (error) {
    const unprojected =
      error instanceof NavigationUnavailable ||
      (error instanceof Error &&
        (error.constructor === Error ||
          String((error as Error & { code?: string }).code ?? '').startsWith('SQLITE_')));
    if (!unprojected) throw error;
    return 'unavailable';
  }
}

export class ReviewSkipResources implements ResourceProvider {
  capture(sql: ReadSql, _request: FastifyRequest, key: string): ResourceSnapshot | null {
    if (key === '/api/review/queue')
      return {
        revision: review_queue_revision(sql),
        read: () => read_review_queue(sql),
      };
    if (key === '/api/review-skips') return content_snapshot({ entries: read_review_skips(sql) });
    return null;
  }
}

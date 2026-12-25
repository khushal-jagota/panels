/** Adapted from T3 Code b79d277c (apps/server/src/provider/acp/AntigravityTurnOutcome.ts).
 * Copyright (c) 2026 T3 Tools Inc. MIT permission notice: server/conversation/usage/T3-LICENSE.
 */
/**
 * agy reports an upstream API failure as a chat message and `end_turn`; its session database ends
 * that turn with an error step.
 */
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import BetterSqlite3 from 'better-sqlite3';
import { parse_datetime } from '../../../conversation/backend_usage/logic/windows.ts';
import type { AcpPromptFailure, AcpPromptOutcomeWatch } from '../../acp/flavor.ts';
import {
  AGY_APP_DATA_DIRECTORY_NAME,
  ERROR_STEP_PAYLOAD_READ_LIMIT_BYTES,
  SESSION_DATABASE_BUSY_TIMEOUT_MS,
} from './configuration.ts';
import { nested, protobuf_fields, text_at } from './transcript_parser.ts';

const ERROR_STEP_TYPE = 17;
const API_ERROR = /Error (\d{3}), Message: (.+?), Status: ([A-Z_]+)/s;
// agy 1.6 writes the error as JSON. Older versions wrote it as a Go map, without the quotes.
const QUOTA_EXHAUSTED = /\breason(?:"\s*)?:\s*"?QUOTA_EXHAUSTED\b/;
const QUOTA_RESETS_AT = /\bquotaResetTimeStamp(?:"\s*)?:\s*"?([^"\s\]]+)/;
const QUOTA_OF_SOME_MODELS = /\bquota reached\. Please switch to [^.]+ models\b/;
const SESSION_ID = /^[\w-]+$/;
export const QUOTA_EXHAUSTED_TEXT = 'You have reached your Antigravity quota for this period.';
const KEY_REFUSED = /\breason:API_KEY_INVALID\b/;
const KEY_REFUSED_TEXT = 'Google refused the Gemini key of Antigravity. It needs a new key.';
const UNEXPLAINED_ERROR_TEXT = 'Antigravity stopped this turn because of an error.';

function read_steps<T>(path: string, read: (database: BetterSqlite3.Database) => T): T | undefined {
  const database = new BetterSqlite3(path, {
    readonly: true,
    fileMustExist: true,
    timeout: SESSION_DATABASE_BUSY_TIMEOUT_MS,
  });
  try {
    const has_steps = database
      .prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'steps'")
      .get();
    return has_steps === undefined ? undefined : read(database);
  } finally {
    database.close();
  }
}
function last_index(database: BetterSqlite3.Database): number {
  const row = database.prepare('SELECT max(idx) AS idx FROM steps').get() as
    { idx: unknown } | undefined;
  return typeof row?.idx === 'number' ? row.idx : -1;
}
function newest_step_after(
  database: BetterSqlite3.Database,
  index: number,
): { type: unknown; payload: unknown } | undefined {
  return database
    .prepare(
      `SELECT step_type AS type, substr(step_payload, 1, ?) AS payload
       FROM steps WHERE idx > ? ORDER BY idx DESC LIMIT 1`,
    )
    .get(ERROR_STEP_PAYLOAD_READ_LIMIT_BYTES, index) as
    { type: unknown; payload: unknown } | undefined;
}
/** agy 1.6 saves its error line in field 24.3.2 of the step; '' when the step has another shape. */
function error_line(payload: Uint8Array): string {
  try {
    return text_at(nested(nested(protobuf_fields(payload), 24), 3), 2);
  } catch {
    return '';
  }
}
function error_step_failure(type: unknown, payload: unknown): AcpPromptFailure | null {
  if (type !== ERROR_STEP_TYPE) return null;
  const bytes = payload instanceof Uint8Array ? payload : new Uint8Array();
  const text = new TextDecoder().decode(bytes);
  if (QUOTA_EXHAUSTED.test(text))
    return {
      text: QUOTA_EXHAUSTED_TEXT,
      account_limit: {
        resets_at: parse_datetime(QUOTA_RESETS_AT.exec(text)?.[1])?.toISOString() ?? null,
        this_model_only: QUOTA_OF_SOME_MODELS.test(text),
      },
    };
  if (KEY_REFUSED.test(text)) return { text: KEY_REFUSED_TEXT, account_limit: null };
  const reason = API_ERROR.exec(text)?.[2]!.trim() || error_line(bytes);
  return {
    text: reason || UNEXPLAINED_ERROR_TEXT,
    account_limit: null,
  };
}
/** Take the baseline now, before the prompt is written. */
export function watch_antigravity_prompt_outcome(
  home: string,
  session_id: string,
): AcpPromptOutcomeWatch {
  if (!SESSION_ID.test(session_id)) return { failure: async () => null };
  const path = join(home, AGY_APP_DATA_DIRECTORY_NAME, 'conversations', `${session_id}.db`);
  let baseline: number | null;
  try {
    baseline = existsSync(path) ? (read_steps(path, last_index) ?? -1) : -1;
  } catch {
    baseline = null;
  }
  return {
    async failure() {
      if (baseline === null) return null;
      try {
        const step = read_steps(path, (database) => newest_step_after(database, baseline!));
        return step === undefined ? null : error_step_failure(step.type, step.payload);
      } catch {
        return null;
      }
    },
  };
}

import type { ReadSql } from '../../../core/database/contracts.ts';
import { message_content_text } from '../../message_content.ts';
import { shell_command } from '../../recognized_tool_calls.ts';
import { conversation_event_payload_from_canonical_json as decode } from '../../record/codec.ts';
import { read_payload } from '../../record/data/tool_results.ts';
import type { Source } from '../logic/layout.ts';
import { supplied, summarize, commands, activity_steps } from '../logic/memory.ts';

export function is_memory_call(tool: import('../../events.ts').ToolCallStartedEventPayload) {
  return /(?:memory\s+use|gbrain(?:__|\/))/.test(shell_command(tool));
}

export function add_memory(sql: ReadSql, id: string, row: Source, latest: number) {
  const prompt = row.payload;
  if (prompt.kind !== 'prompt' || prompt.memory_pages === null) return;
  const steps = supplied(message_content_text(prompt.content));
  const next = sql.get<{ sequence: number }>(
    `SELECT sequence FROM conversation_events WHERE conversation_id=? AND kind='prompt' AND sequence>? AND json_extract(payload,'$.memory_pages') IS NOT NULL ORDER BY sequence LIMIT 1`,
    [id, row.sequence],
  );
  // Tool groups can leave the middle calls out of the visible history.
  const starts = sql.all<{ sequence: number; payload: string }>(
    `SELECT sequence,payload FROM conversation_events WHERE conversation_id=? AND kind='tool_call_started' AND sequence BETWEEN ? AND ? AND (instr(payload,'memory') OR instr(payload,'gbrain')) ORDER BY sequence`,
    [id, row.sequence + 1, next ? next.sequence - 1 : latest],
  );
  for (const start of starts) {
    const tool = decode('tool_call_started', start.payload);
    if (tool.kind !== 'tool_call_started') continue;
    const calls = commands(shell_command(tool));
    if (!calls.length) continue;
    const result = sql.get<{ sequence: number; payload: string }>(
      `SELECT sequence,payload FROM conversation_events WHERE conversation_id=? AND kind='tool_call_finished' AND sequence>? AND json_extract(payload,'$.tool_call_id')=? ORDER BY sequence LIMIT 1`,
      [id, start.sequence, tool.tool_call_id],
    );
    const finished =
      result &&
      read_payload(
        sql,
        { conversation_id: id, sequence: result.sequence },
        'tool_call_finished',
        result.payload,
      );
    if (finished && finished.kind !== 'tool_call_finished') continue;
    const end = result
      ? undefined
      : sql.get<{ sequence: number }>(
          "SELECT sequence FROM conversation_events WHERE conversation_id=? AND kind='turn_ended' AND sequence>? ORDER BY sequence LIMIT 1",
          [id, start.sequence],
        );
    const actions = activity_steps(
      calls,
      finished?.detail ?? '',
      finished?.tool_call_status ?? (end ? 'failed' : 'running'),
    );
    if (!actions.length) continue;
    steps.push(...actions);
    row.changed_sequence = Math.max(
      row.changed_sequence,
      result?.sequence ?? end?.sequence ?? start.sequence,
    );
  }
  row.memory = summarize(steps);
  row.effect.team_visible = steps.length > 0;
}

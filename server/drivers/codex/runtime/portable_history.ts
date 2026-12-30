/** A response can also occur inside a compaction's replacement history. Never edit tool output. */
function portable_item(item: Record<string, unknown>) {
  if (item.type === 'compaction' || (item.type === 'reasoning' && item.encrypted_content))
    return null;
  const { encrypted_content, encrypted_function_args, ...visible } = item;
  return visible;
}

export function portable_history(line: string, first_copy = false): string | null {
  const entry = JSON.parse(line);
  const { type, payload } = entry;
  if (first_copy && type === 'event_msg' && payload?.type === 'token_count') return null;
  if (type === 'response_item') {
    if (
      payload.type !== 'compaction' &&
      !payload.encrypted_content &&
      !payload.encrypted_function_args
    )
      return line;
    const item = portable_item(payload);
    return item === null ? null : JSON.stringify({ ...entry, payload: item });
  }
  if (type !== 'compacted' || !Array.isArray(payload?.replacement_history)) return line;
  // Dropping only the opaque summary would hide the original messages that it replaced.
  if (payload.replacement_history.some((item: { type: string }) => item.type === 'compaction'))
    return null;
  const items = payload.replacement_history.map(portable_item).filter(Boolean);
  return JSON.stringify({ ...entry, payload: { ...payload, replacement_history: items } });
}

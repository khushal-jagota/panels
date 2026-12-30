import type { CopyToolOutput } from '../../../conversation/backends/contracts.ts';
/** Preserve the UUID chain even for an assistant entry containing only private thinking. */
export function portable_history(line: string, first_copy = false): string {
  const entry = JSON.parse(line);
  const blocks = entry.message?.content;
  if (entry.type !== 'assistant' || !Array.isArray(blocks)) return line;
  // Usage scans cannot recognize a copied charge when both IDs are absent.
  const unkeyed = first_copy && entry.message.usage && !entry.message.id && !entry.requestId;
  if (unkeyed) delete entry.message.usage;
  const content = blocks.filter(
    (block) => block.type !== 'thinking' && block.type !== 'redacted_thinking',
  );
  if (!unkeyed && content.length === blocks.length) return line;
  return JSON.stringify({ ...entry, message: { ...entry.message, content } });
}

/** A large tool result carries a preview plus a reference to a file in the originating login. */
export async function relocate_output(line: string, copy: CopyToolOutput): Promise<string> {
  if (!line.includes('persistedOutputPath')) return line;
  const entry = JSON.parse(line);
  const old = entry.toolUseResult?.persistedOutputPath;
  const blocks = entry.message?.content;
  if (entry.type !== 'user' || typeof old !== 'string' || !Array.isArray(blocks)) return line;
  const reference = 'Full output saved to: ' + old + '\n';
  for (const block of blocks) {
    if (
      block.type !== 'tool_result' ||
      typeof block.content !== 'string' ||
      !block.content.startsWith('<persisted-output>\n') ||
      !block.content.includes(reference)
    )
      continue;
    const saved = await copy(old);
    if (saved === old) return line;
    entry.toolUseResult.persistedOutputPath = saved;
    block.content = block.content.replace(reference, () => 'Full output saved to: ' + saved + '\n');
    return JSON.stringify(entry);
  }
  return line;
}

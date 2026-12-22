/** Text still arriving, drawn as it will look once it is whole.
 *
 * The words so far can stop part way through a mark: inside bold, a code span, a link or a
 * table row. Drawn as they stand, the reader sees the raw marks until the rest arrives. This
 * closes what is open for now, so each refresh reads like the finished message. */
export function repairStreamingText(source: string): string {
  const fences = (source.match(/^ {0,3}(```|~~~)/gm) ?? []).length;
  if (fences % 2 === 1) return source + "\n```";
  const lines = source.split("\n");
  const last = lines[lines.length - 1] ?? "";
  if (/^\s*\|/.test(last) && !/\|\s*$/.test(last)) {
    lines.pop();
    return lines.join("\n");
  }
  let tail = lines.pop() ?? "";
  tail = tail.replace(/\[([^\]]*)\]\([^)]*$/, "$1").replace(/\[([^\]]*)$/, "$1");
  if (((tail.match(/`/g) ?? []).length) % 2 === 1) tail += "`";
  const outsideCode = tail.replace(/`[^`]*`/g, "");
  if (((outsideCode.match(/\*\*/g) ?? []).length) % 2 === 1) {
    // Closing a bold opened with nothing in it would draw "****" as a horizontal rule.
    tail = /\*\*\s*$/.test(tail) ? tail.replace(/\*\*\s*$/, "") : tail.replace(/\s+$/, "") + "**";
  }
  lines.push(tail);
  return lines.join("\n");
}

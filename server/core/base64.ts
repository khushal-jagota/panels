/** Buffer accepts stray characters. Check bounded chunks so a large clip cannot exhaust the RegExp stack. */
export function valid_base64(text: string): boolean {
  if (text.length % 4 !== 0) return false;
  const end = text.length - (text.endsWith('==') ? 2 : text.endsWith('=') ? 1 : 0);
  for (let start = 0; start < end; start += 8192) {
    if (/[^A-Za-z0-9+/]/.test(text.slice(start, Math.min(start + 8192, end)))) return false;
  }
  return true;
}

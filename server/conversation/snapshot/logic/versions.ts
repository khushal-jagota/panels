// A trailing period is sentence punctuation, so `GitHub Copilot CLI 1.0.125.` reads as 1.0.125.
// The guard still rejects a period that a digit follows, which keeps a four-part number and an IP
// address out, including a four-part value that ends in punctuation such as `1.2.3.4.`.
const VERSION_PATTERN = /(?<![\d.])v?(\d+\.\d+\.\d+)(?!\.?\d)/;
export function parse_version(output: string): string | null {
  return VERSION_PATTERN.exec(output)?.[1] ?? null;
}
export function version_is_newer(latest: string, installed: string): boolean {
  const parts = (value: string) => value.split('.').map(Number);
  if (!/^\d+(?:\.\d+)*$/.test(latest) || !/^\d+(?:\.\d+)*$/.test(installed))
    return latest !== installed;
  const first = parts(latest);
  const second = parts(installed);
  for (let index = 0; index < Math.max(first.length, second.length); index++) {
    if (first[index] === undefined) return false;
    if (second[index] === undefined) return true;
    if (first[index] !== second[index]) return first[index] > second[index];
  }
  return false;
}

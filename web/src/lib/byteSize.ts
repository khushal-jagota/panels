const UNITS = [[1e12, "TB"], [1e9, "GB"], [1e6, "MB"], [1e3, "KB"], [1, "B"]] as const;

/** A size in units of 1,000: "692 B", "1.7 KB", "262 MB". It rounds down, so the text of a limit
 *  never names more than the limit. From 100 up in a unit it has no decimal. */
export function byteSizeText(bytes: number): string {
  const [unit, name] = UNITS.find(([size]) => Math.abs(bytes) >= size) ?? UNITS[UNITS.length - 1];
  const amount = bytes / unit;
  return `${unit === 1 || Math.abs(amount) >= 100 ? Math.trunc(amount) : (Math.trunc((bytes * 10) / unit) / 10).toFixed(1)} ${name}`;
}

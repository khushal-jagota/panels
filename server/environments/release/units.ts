/** One systemd unit value. */
export function unit_value(value: string): string {
  if (value.includes('\0')) throw new Error('Unit values must not contain NUL');
  return JSON.stringify(value).replaceAll('%', '%%');
}

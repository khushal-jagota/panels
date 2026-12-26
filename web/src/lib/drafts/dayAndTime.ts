/** "today at 09:42", "yesterday at 16:12" or "3 Dec at 16:12". */
export function dayAndTime(at: Date, now = new Date()): string {
  const midnight = (day: Date) => new Date(day.getFullYear(), day.getMonth(), day.getDate()).getTime();
  const days = Math.round((midnight(now) - midnight(at)) / 86_400_000);
  const time = at.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", hour12: false });
  const day = days === 0 ? "today" : days === 1 ? "yesterday" : at.toLocaleDateString([], { day: "numeric", month: "short" });
  return `${day} at ${time}`;
}

import type { AccountLimit } from '../backends/contracts.ts';

const RESET_TIME = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'UTC',
  day: 'numeric',
  month: 'long',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
});
/** Both apps read this sentence back (`usageLimit` in the web app, `UsageLimit` on the iPhone), so its form is a contract. */
export function account_limit_message(
  tool: string,
  /** Null: the program has one account. */
  account_name: string | null,
  limit: AccountLimit,
  now: Date,
): string {
  const account = account_name === null ? '' : ` account "${account_name}"`;
  const reached = `${tool}${account} is at its usage limit${limit.this_model_only ? ' for this model' : ''}.`;
  const resets_at = limit.resets_at === null ? null : new Date(limit.resets_at);
  // A comparison with an unreadable time is false too, so it is left out.
  if (resets_at === null || !(resets_at > now)) return reached;
  const part = Object.fromEntries(
    RESET_TIME.formatToParts(resets_at).map(({ type, value }) => [type, value]),
  );
  return `${reached} It resets on ${part.day} ${part.month} at ${part.hour}:${part.minute} UTC.`;
}

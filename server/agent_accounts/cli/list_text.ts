/** The text of `staff account list`. */
import { scalar_text as scalar } from '../../cli/text.ts';
import type { AccountList, AccountOnMachine } from '../contracts.ts';

/** The transport keeps numbers as exact markers. */
const number = (value: unknown): number => Number(scalar(value));

function age_text(seconds: number): string {
  if (seconds < 60) return 'under 1 minute old';
  const [count, unit] =
    seconds < 3600
      ? [Math.floor(seconds / 60), 'minute']
      : seconds < 86400
        ? [Math.floor(seconds / 3600), 'hour']
        : [Math.floor(seconds / 86400), 'day'];
  return `${count} ${unit}${count === 1 ? '' : 's'} old`;
}
const SIGN_IN: Record<AccountOnMachine['sign_in'], string> = {
  signed_in: 'signed in',
  signed_out: 'not signed in',
  unknown: 'sign-in not known',
  unconfirmed: 'sign-in not confirmed',
};
const WINDOWS: Record<string, string> = { five_hour: '5 hours', seven_day: '7 days' };

function reset_text(resets_at: string | null, remaining_percent: number): string {
  if (resets_at !== null) return `resets ${resets_at}`;
  return remaining_percent === 100 ? 'not started' : 'reset time not known';
}
function machine_lines({
  machine_name,
  sign_in,
  login,
  refusal,
  usage,
  answered,
}: AccountOnMachine): string[] {
  const who = sign_in !== 'signed_out' && login ? ` as ${login}` : '';
  const lines = [`    ${machine_name}: ${SIGN_IN[sign_in]}${who}`];
  if (refusal && sign_in !== 'signed_out') lines.push(`      ${refusal}`);
  if (!answered) lines.push('      This machine did not answer.');
  if (sign_in === 'signed_out' && !usage?.windows.length) return lines;
  const age = usage?.age_seconds == null ? '' : ` (${age_text(number(usage.age_seconds))})`;
  for (const { kind, model_id, remaining_percent, resets_at } of usage?.windows ?? [])
    lines.push(
      `      ${WINDOWS[kind] ?? kind}${model_id ? ` · ${model_id}` : ''}: ` +
        `${scalar(remaining_percent)}% left, ${reset_text(resets_at, number(remaining_percent))}${age}`,
    );
  if (!usage?.windows.length)
    lines.push(
      age && !usage?.failure
        ? `      No figures yet. A new account can look like this.${age}`
        : `      How much is left: not known${age}`,
    );
  if (usage?.failure) lines.push(`      The last refresh failed: ${usage.failure}`);
  return lines;
}
export function account_list_text({ accounts }: AccountList): string {
  const lines: string[] = [];
  let program: string | null = null;
  for (const account of accounts) {
    if (account.program !== program) lines.push((program = account.program));
    if (
      accounts.some(
        (other) => other.program === account.program && other.account_id !== account.account_id,
      )
    )
      lines.push(`  ${account.name}`);
    lines.push(...account.machines.flatMap(machine_lines));
  }
  return lines.length ? lines.join('\n') : 'No accounts.';
}

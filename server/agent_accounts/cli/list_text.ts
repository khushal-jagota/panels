/** The text of `panels account list`. */
import type { AccountList, AccountOnMachine } from '../contracts.ts';

export function age_text(seconds: number): string {
  if (seconds < 60) return 'under 1 minute old';
  const [count, unit] =
    seconds < 3600
      ? [Math.floor(seconds / 60), 'minute']
      : seconds < 86400
        ? [Math.floor(seconds / 3600), 'hour']
        : [Math.floor(seconds / 86400), 'day'];
  return `${count} ${unit}${count === 1 ? '' : 's'} old`;
}
function sign_in_text({ signed_in, login, plan }: AccountOnMachine): string {
  if (signed_in === null) return 'sign-in not known';
  if (!signed_in) return 'not signed in';
  return ['signed in' + (login ? ` as ${login}` : ''), ...(plan ? [plan] : [])].join(', ');
}
function machine_lines(machine: AccountOnMachine): string[] {
  const lines = [`    ${machine.machine_name}: ${sign_in_text(machine)}`];
  if (!machine.answered) lines.push('      This machine did not answer. Its figures can be old.');
  const age = machine.age_seconds === null ? '' : ` (${age_text(machine.age_seconds)})`;
  for (const { label, remaining_percent, resets_at } of machine.windows)
    lines.push(
      `      ${label}: ${remaining_percent}% left${resets_at ? `, resets ${resets_at}` : ''}${age}`,
    );
  if (machine.failure) lines.push(`      Last refresh failed: ${machine.failure}`);
  else if (machine.signed_in && !machine.windows.length)
    lines.push('      No figures of how much is left');
  return lines;
}
export function account_list_text({ accounts }: AccountList): string {
  const lines: string[] = [];
  let program: string | null = null;
  for (const account of accounts) {
    if (account.backend_key !== program) lines.push((program = account.backend_key));
    lines.push(`  ${account.name}${account.is_default ? ' (default)' : ''}`);
    lines.push(...account.machines.flatMap(machine_lines));
  }
  return lines.length ? lines.join('\n') : 'No accounts.';
}

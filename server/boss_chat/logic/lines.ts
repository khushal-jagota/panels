/** What a place says in its own words. */
export const NOT_REACHED = 'This message did not reach The Boss.';
/** For a message that the home did not keep, so that no button can send it again. */
export const REFUSED = `${NOT_REACHED} Send it again.`;
export const NOT_SURE = 'I do not know if The Boss got this message.';

export const boss_url = (origin: string | null): string | null =>
  origin && `${origin}/#/workspace/chief-of-staff`;
const open_link = (origin: string | null): string =>
  origin === null ? 'Open the Regular Staff app.' : `[Open Regular Staff](${boss_url(origin)})`;

export function restore_line(restored_at: number, time_zone: string): string {
  const time = new Intl.DateTimeFormat('en-GB', {
    timeZone: time_zone,
    hour: '2-digit',
    minute: '2-digit',
  }).format(restored_at * 1000);
  return `Regular Staff went back to a backup. I took nothing that you wrote before ${time}. Send it again if you still need it.`;
}
/** What The Boss says when its work ends with a fault. */
export const failed_line = (reason: string | null, origin: string | null): string =>
  [`I stopped because of a problem.`, reason, open_link(origin)].filter(Boolean).join('\n\n');

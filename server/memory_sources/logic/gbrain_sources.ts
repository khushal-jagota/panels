import { createHash } from 'node:crypto';
import type { MemoryLink, MemoryService } from '../contracts.ts';
import { PASS_NAME } from '../door/index.ts';

const WITH_PASS = ['--token-env', PASS_NAME] as const;
const GOOGLE = { gmail: 'gmail', googlecalendar: 'calendar', googlecontacts: 'contacts' } as const;

/**
 * The same person, channel or link always gives the same source, also after a person disconnects an
 * account and connects it again. So GBrain goes on where it stopped and reads nothing two times.
 */
export function source_id(kind: MemoryService | 'link', ...parts: readonly string[]): string {
  const key = createHash('sha256').update(JSON.stringify(parts)).digest('hex').slice(0, 12);
  return `${kind}-${key}`;
}
/** What GBrain must know when it first sees the account. Null when it cannot read the service. */
export function account_options(service: MemoryService, person: string): readonly string[] | null {
  switch (service) {
    case 'gmail':
    case 'googlecalendar':
    case 'googlecontacts':
      return [
        ...['--kind', 'google', '--account', person, '--services', GOOGLE[service]],
        ...['--access', 'env', ...WITH_PASS],
      ];
    case 'github':
      return ['--kind', 'github', '--scope', 'auto', ...WITH_PASS];
    case 'fireflies':
      return [
        '--kind',
        'meetings',
        '--provider',
        'fireflies',
        '--transcript',
        'full',
        ...WITH_PASS,
      ];
    default:
      return null;
  }
}
/** GBrain cannot change the channels of a source, so each channel is a source. */
export function channel_options(channel: string, time_zone: string): readonly string[] {
  return ['--kind', 'slack', '--channels', channel, '--timezone', time_zone, ...WITH_PASS];
}
export function link_options({ kind, url }: MemoryLink): readonly string[] {
  const option = {
    youtube_channel: '--youtube-channel',
    youtube_playlist: '--youtube-playlist',
    feed: /podcast/i.test(url) ? '--podcast-feed' : '--blog-feed',
  }[kind];
  return ['--kind', 'published-works', option, url];
}

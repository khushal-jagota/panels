import { PlannerError } from '../../core/contracts.ts';
import type { MemoryLink } from '../contracts.ts';

const YOUTUBE = /^(?:www\.|m\.)?youtube\.com$/;
/** GBrain cannot read a podcast there. */
const CLOSED =
  /(?:^|\.)(?:spotify\.com|pca\.st|pocketcasts\.com|music\.amazon\.[\w.]+|audible\.[\w.]+)$/;

/** A person can leave out "https://". */
export function public_link(entered: string): string {
  const text = entered.trim();
  let url: URL | null = null;
  try {
    url = new URL(/^[a-z][a-z\d+.-]*:/i.test(text) ? text : `https://${text}`);
  } catch {
    // The check below refuses it.
  }
  if (!url || !/^https?:$/.test(url.protocol) || !url.hostname.includes('.') || url.username)
    throw new PlannerError('validation', 'Enter the full address of a public page.');
  if (CLOSED.test(url.hostname))
    throw new PlannerError(
      'validation',
      'This page shares no public list of episodes. Enter the Apple Podcasts link or the RSS feed.',
    );
  if (YOUTUBE.test(url.hostname) && kind_of(url.href) === 'feed')
    throw new PlannerError('validation', 'Enter the link of a YouTube channel or playlist.');
  url.hash = '';
  return url.href;
}
export function kind_of(link: string): MemoryLink['kind'] {
  const { hostname, pathname, searchParams } = new URL(link);
  if (!YOUTUBE.test(hostname)) return 'feed';
  if (pathname === '/playlist' && searchParams.has('list')) return 'youtube_playlist';
  return /^\/(?:@[^/]+|channel\/[^/]+|c\/[^/]+|user\/[^/]+)/.test(pathname)
    ? 'youtube_channel'
    : 'feed';
}

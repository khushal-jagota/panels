import { reporter } from '../failures/report';
import { refused, UpdateFault } from './failures';
import { app, net } from 'electron';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { desktopRelease, newestDesktopRelease } from './logic';
import type { DesktopRelease } from './contracts';
import { RELEASE_PAGES, releaseRepository, REPOSITORY_API } from '../this_computer/release';


export async function updateFeed(signal?: AbortSignal): Promise<string> {
  const feed = await releaseFeed('mac', signal);
  if (!feed) throw new Error('No stable desktop release exists');
  return feed.url;
}

export async function releaseFeed(platform: 'mac' | 'linux', signal?: AbortSignal) {
  const report = reporter();
  const metadata = JSON.parse(await readFile(join(app.getAppPath(), 'package.json'), 'utf8'));
  if (metadata.updateFeed !== undefined) {
    const feed = metadata.updateFeed;
    if (feed?.provider !== 'generic' || typeof feed.url !== 'string') throw new Error('Invalid packaged proof feed');
    const url = new URL(feed.url);
    if (!['http:', 'https:'].includes(url.protocol)) throw new Error('Invalid packaged proof feed URL');
    return { url: url.href, version: undefined };
  }

  let repository: string | undefined;
  const releases: DesktopRelease[] = [];
  const feeds = new Map<string, string>();
  // GitHub returns releases in creation order, which need not equal desktop version order.
  for (let page = 1; page <= RELEASE_PAGES; page++) {
    const response = await net.fetch(`${REPOSITORY_API}/releases?per_page=100&page=${page}`, {
      headers: { Accept: 'application/vnd.github+json' },
      cache: 'no-store',
      redirect: 'error',
      signal: signal ?? AbortSignal.timeout(30_000),
    });
    if (!response.ok) {
      refused(response, 'check', report);
      throw new Error(`Desktop release lookup failed: ${response.status}`);
    }
    const body = await response.text();
    let entries: unknown;
    try { entries = JSON.parse(body); }
    catch { throw new UpdateFault('metadata', 'Invalid desktop release list'); }
    if (!Array.isArray(entries)) throw new UpdateFault('metadata', 'Invalid desktop release list');
    for (const entry of entries) {
      if (typeof entry?.tag_name !== 'string' || typeof entry.draft !== 'boolean' || typeof entry.prerelease !== 'boolean') continue;
      const release = desktopRelease(entry.tag_name, entry.draft, entry.prerelease, platform);
      if (!release) continue;
      const tag = encodeURIComponent(release.tag);
      const current = releaseRepository(entry.html_url, tag);
      if (!current || (repository && repository !== current))
        throw new UpdateFault('metadata', 'Desktop release URL differs from the official repository');
      repository = current;
      releases.push(release);
      feeds.set(release.tag, `https://github.com/${repository}/releases/download/${tag}/`);
    }
    if (entries.length < 100) break;
  }
  const newest = newestDesktopRelease(releases);
  if (!newest) return null;
  return { url: feeds.get(newest.tag)!, version: newest.version.join('.') };
}

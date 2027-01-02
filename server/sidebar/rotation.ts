import { readFileSync, renameSync, writeFileSync } from 'node:fs';

type History = { seen: string[]; lastStory: number | null; offerNext: boolean };
const WEEK = 7 * 86400;

function readHistory(path: string): History {
  try {
    return JSON.parse(readFileSync(path, 'utf8'));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    return { seen: [], lastStory: null, offerNext: false };
  }
}

function save(path: string, history: History) {
  writeFileSync(path + '.new', JSON.stringify(history));
  renameSync(path + '.new', path);
}

/** Reading ahead in Settings takes that story out without spending a sidebar turn. */
export function openedStory(path: string, id: string) {
  const history = readHistory(path);
  if (history.seen.includes(id)) return;
  history.seen.push(id);
  save(path, history);
}

/** One synchronous turn on the home. Two windows cannot both take the same story. */
export function takeStory(
  path: string,
  eligible: string[],
  hasOffer: boolean,
  now: number,
): string | null {
  const history = readHistory(path);
  const story =
    (hasOffer && history.offerNext) ||
    (history.lastStory !== null && now < history.lastStory + WEEK)
      ? null
      : (eligible.find((id) => !history.seen.includes(id)) ?? null);
  if (story) {
    history.seen.push(story);
    history.lastStory = now;
    history.offerNext = true;
  } else if (hasOffer && history.offerNext) {
    history.offerNext = false;
  } else return null;
  save(path, history);
  return story;
}

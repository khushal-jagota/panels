/** The posts of the person and the posts that name them. GBrain has only a recipe for X. */
import type { OutsidePage } from '../../memory/contracts.ts';
import { local_minute } from '../logic/times.ts';
import type { AskService, Reader } from './contracts.ts';
import { list_of, page_part, record_of, text_of } from './records.ts';

/** X charges for each post, so one reading stops after this many pages of 100. */
const MAXIMUM_PAGES = 5;

interface Person {
  id: string;
  name: string;
  username: string;
}
interface LastRead {
  /** X charges for this answer too, so it is asked one time. Another person starts without it. */
  person: Person;
  /** For each list, the post up to which all are read. */
  tweets?: string;
  mentions?: string;
  /** For each list, the older posts that did not come yet. */
  rest?: { tweets?: Rest; mentions?: Rest };
}
interface Rest {
  /** The newest post that was read. */
  newest: string;
  /** The oldest one. The next reading goes on with the posts before it. */
  until: string;
  /** Only the first reading has an end, because it could go back for years. */
  pages_left?: number;
}
type Post = { readonly post: unknown; readonly author: string };

export const read_x: Reader = async function* (ask, saved, _now, time_zone) {
  let last = saved as LastRead | null;
  const person = last?.person ?? (await who_is_it(ask));
  const { id, username } = person;
  for (const list of ['tweets', 'mentions'] as const) {
    const own = list === 'tweets';
    const start = { since: last?.[list], rest: last?.rest?.[list] };
    for await (const { posts, since, rest } of new_posts(
      ask,
      `/users/${id}/${list}`,
      start,
      own ? person : undefined,
    )) {
      last = { ...last, person, [list]: since, rest: { ...last?.rest, [list]: rest } };
      yield {
        pages: posts
          // A post of the person that also names them is in both lists.
          .filter(({ post }) => own || text_of(post, 'author_id') !== id)
          .map((post) => page(post, `Post ${own ? 'by' : 'to'} @${username} on X`, time_zone)),
        last_read: last,
      };
    }
  }
};
async function who_is_it(ask: AskService): Promise<Person> {
  const { user } = (await ask.tool('user_lookup_me', {})) as { user?: unknown };
  const id = text_of(user, 'id');
  const username = text_of(user, 'username');
  if (!id || !username) throw new Error('X did not say whose account this is.');
  return { id, name: text_of(user, 'name'), username };
}
/**
 * Gives each page of new posts, the newest first, with the place from which a later reading goes on.
 * X can charge for each author that comes with the posts, so it gives them only when unknown.
 */
async function* new_posts(
  ask: AskService,
  endpoint: string,
  { since, rest }: { since: string | undefined; rest: Rest | undefined },
  author: Person | undefined,
): AsyncGenerator<{ posts: Post[]; since: string | undefined; rest: Rest | undefined }> {
  const pages = rest?.pages_left ?? MAXIMUM_PAGES;
  const before = rest?.until;
  let { newest, until } = rest ?? { newest: '', until: '' };
  let next = '';
  for (let left = pages - 1; left >= 0; left--) {
    const answer = await ask.direct(endpoint, {
      max_results: '100',
      'tweet.fields': 'created_at,author_id,note_tweet',
      ...(author ? {} : { expansions: 'author_id', 'user.fields': 'username,name' }),
      ...(since ? { since_id: since } : {}),
      ...(before ? { until_id: before } : {}),
      ...(next ? { pagination_token: next } : {}),
    });
    const authors = new Map(
      (author ? [author] : list_of(record_of(answer, 'includes'), 'users')).map((user) => [
        text_of(user, 'id'),
        `${text_of(user, 'name')} (@${text_of(user, 'username')})`,
      ]),
    );
    const posts = list_of(answer, 'data').map((post) => ({
      post,
      author: authors.get(text_of(post, 'author_id')) ?? 'Unknown',
    }));
    const meta = record_of(answer, 'meta');
    newest ||= text_of(meta, 'newest_id');
    until = text_of(posts.at(-1)?.post, 'id') || until;
    next = text_of(meta, 'next_token');
    if (!next || (!since && left === 0)) {
      yield { posts, since: newest || since, rest: undefined };
      return;
    }
    // Without a post there is no place yet, and the next page follows at once.
    if (!until) continue;
    yield { posts, since, rest: { newest, until, ...(since ? {} : { pages_left: left }) } };
  }
}
function page({ post, author }: Post, title: string, time_zone: string): OutsidePage {
  const id = text_of(post, 'id');
  const written = text_of(post, 'created_at');
  const { date } = local_minute(written, time_zone);
  // A long post has its whole text only here.
  const text = text_of(record_of(post, 'note_tweet'), 'text') || text_of(post, 'text');
  return {
    slug: `x/${page_part(id)}`,
    type: 'tweet',
    title: `${title}, ${date}`,
    date,
    text: `${author}, ${written}\n\n${text}\n\nhttps://x.com/i/status/${id}`,
  };
}

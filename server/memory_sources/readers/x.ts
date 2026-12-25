/** The posts of the person and the posts that name them. GBrain has only a recipe for X. */
import type { OutsidePage } from '../../memory/contracts.ts';
import type { AskService, Reader } from './contracts.ts';
import { list_of, page_part, record_of, text_of } from './records.ts';

/** X charges for each post, so the first read stops after this many pages of 100. */
const MAXIMUM_PAGES = 5;

interface Person {
  id: string;
  name: string;
  username: string;
}
interface LastRead {
  /** X charges for this answer too, so it is asked one time. Another person starts without it. */
  person: Person;
  /** The newest post that was read, for each list. */
  tweets?: string;
  mentions?: string;
}
export const read_x: Reader = async (ask, saved) => {
  const last = saved as LastRead | null;
  const person = last?.person ?? (await who_is_it(ask));
  const { id, username } = person;
  const own = await new_posts(ask, `/users/${id}/tweets`, last?.tweets, person);
  const mentions = await new_posts(ask, `/users/${id}/mentions`, last?.mentions);
  return {
    // A post of the person that also names them is in both lists.
    pages: [
      ...mentions.posts.map((post) => page(post, `Post to @${username} on X`)),
      ...own.posts.map((post) => page(post, `Post by @${username} on X`)),
    ],
    last_read: { person, tweets: own.newest, mentions: mentions.newest } satisfies LastRead,
  };
};
async function who_is_it(ask: AskService): Promise<Person> {
  const { user } = (await ask.tool('user_lookup_me', {})) as { user?: unknown };
  const id = text_of(user, 'id');
  const username = text_of(user, 'username');
  if (!id || !username) throw new Error('X did not say whose account this is.');
  return { id, name: text_of(user, 'name'), username };
}
/** X can charge for each author that comes with the posts, so it gives them only when unknown. */
async function new_posts(
  ask: AskService,
  endpoint: string,
  since: string | undefined,
  author?: Person,
): Promise<{ posts: Array<{ post: unknown; author: string }>; newest: string | undefined }> {
  const posts: Array<{ post: unknown; author: string }> = [];
  let newest = since;
  let next = '';
  for (let page = 0; page < MAXIMUM_PAGES; page++) {
    const answer = await ask.direct(endpoint, {
      max_results: '100',
      'tweet.fields': 'created_at,author_id,note_tweet',
      ...(author ? {} : { expansions: 'author_id', 'user.fields': 'username,name' }),
      ...(since ? { since_id: since } : {}),
      ...(next ? { pagination_token: next } : {}),
    });
    const authors = new Map(
      (author ? [author] : list_of(record_of(answer, 'includes'), 'users')).map((user) => [
        text_of(user, 'id'),
        `${text_of(user, 'name')} (@${text_of(user, 'username')})`,
      ]),
    );
    for (const post of list_of(answer, 'data'))
      posts.push({ post, author: authors.get(text_of(post, 'author_id')) ?? 'Unknown' });
    const meta = record_of(answer, 'meta');
    // The newest page comes first.
    if (page === 0) newest = text_of(meta, 'newest_id') || since;
    next = text_of(meta, 'next_token');
    if (!next) break;
  }
  return { posts, newest };
}
function page({ post, author }: { post: unknown; author: string }, title: string): OutsidePage {
  const id = text_of(post, 'id');
  const written = text_of(post, 'created_at');
  // A long post has its whole text only here.
  const text = text_of(record_of(post, 'note_tweet'), 'text') || text_of(post, 'text');
  return {
    slug: `x/${page_part(id)}`,
    type: 'tweet',
    title: `${title}, ${written.slice(0, 10)}`,
    date: written.slice(0, 10),
    text: `${author}, ${written}\n\n${text}\n\nhttps://x.com/i/status/${id}`,
  };
}

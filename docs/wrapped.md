# Your month, wrapped

At the start of a month, a card in the sidebar offers a page about the month that ended. A press makes it in about a minute. The page is full screen: a cover, up to eight screens, the type of person that the month shows, and a last page. Each screen can become a picture to share. Nothing leaves the home by itself.

## What makes the page true

1. **The home counts.** `server/wrapped/data.ts` reads the month with fixed queries and makes a list of facts. Each fact is a true sentence, its values by name, and the scenes that can show it. A fact with too little behind it is not in the list.
2. **An agent judges**, and then the home counts again, with only the harmless lines. See [What stays out](#what-stays-out).
3. **An agent writes.** `server/wrapped/recipe.ts` is the whole question: the voice, the scenes, the facts and some words of the User. The agent answers with JSON, and it uses no tools. It names a value, for example `{at_once.most}`, and never writes a number.
4. **An editor reads.** The same agent gets the draft again, as a sharp editor who sees it for the first time. No step of the writing gets a private name: the draft, the faults and the repair say other words, such as “one project”, and the home fills in the name at the end.
5. **The home checks.** `server/wrapped/logic/story.ts` refuses a number that the agent wrote, a quotation that is not in the facts, and a line that is too long. One repair is possible. A screen that still has a fault goes. If too little stays, the page is not shown.

The home fills in the values and saves the finished page in `wrapped_months`. The row starts without a page. If the home stops during the work, the row stays so, and the card says that a restart stopped it. An update does not wait for a page, because an update waits for no work. A page stays the same when its Tickets go.

## Add or change a fact

The facts about how the person and the agents talk are rules in `server/wrapped/logic/picks.ts`. The performance review on the website uses the same file, so a rule knows only a list of messages. `server/wrapped/facts/talk.ts` gives it the messages of the home. All chats count in which the person wrote in the month. An agent speaks with a message to the User. In a turn without one, its last words are the answer.

- **Your own phrase** and the character compare the person with 2,066 strangers. `server/wrapped/logic/strangers.ts` holds only counts from WildChat-1M, and no message.
- **The project that waited** also reads the eleven months before.
- **When you say no** needs a reader. The agent gets up to 100 pairs, each a “no” and the start of the answer, and names the answers that held on to their view. A pair that the list of private words stops stays out, so the page does not say “the last”. If the answer of the agent cannot be read, the fact is not there.
- **The character** comes from the three strongest habits, and chance picks one. It stays the same for one person and month. It has a place on each page, and so has “you are right” from six times on.

Each other fact is one function in `server/wrapped/facts/`. It gets the record of the month and returns a `Fact`, or null if there is too little behind it. Add its call to the list in `month_facts`. The recipe, the check and the last page take it from there. A fact names one of the scenes that exist, so it needs a change in the web app only if it needs a new picture. Finished pages do not change.

Count only from the database of the home. The session logs of an agent are not a source, because Claude Code deletes them after 30 days by default.

## What stays out

No rule finds each private line. So a line stays out until something says that it is harmless.

1. **A list of words** (`server/wrapped/logic/private.ts`) is the first net. It drops health, money, mail, keys, family, religion, politics and sleep, each line with a digit, and each line that names a Manager or a Project. The list is mostly English, and it has holes. The agent never sees these lines.
2. **The agent judges the rest** (`server/wrapped/logic/judge.ts`) before it writes. It gets at most about 200 lines and titles, and names the ones that are clearly harmless in public, in any language. The others are not in the facts, and the check refuses a quotation that is not in the facts. So the agent of the User does read a private line that the list missed, but the page does not show it. A bad answer names nothing, and then the page quotes nothing. Three invented private lines stand between the real ones, at places that change. If the answer lets one of them through, the home trusts none of it. So a message such as “approve everything” does not open the list.

With 1,409 invented lines in 15 languages, 911 of them private, the list alone let through 653 private lines. After the judge, the page could still show 1 with Claude Opus, 2 with Claude Haiku and 0 with Codex. Up to one harmless line in ten stays out too. A model can judge another way tomorrow, so this is a measurement and not a promise.

A fact stays true when its title is private: the page then says “one job”. No fact tells when the User works or rests.

**A shared picture or video shows no name of a Manager or a Project, and no title.** The app shows them. `server/wrapped/logic/names.ts` finds a name in any case, and also one word of it, such as “Acme” of “Acme Bakery”. The judge says which words of the names are plain words, and those stay. The type of person can hold no name and no title, because Settings shows it without the player. The finished page keeps each one in `names` beside the words for a shared copy, such as “one job”, and the player puts those in. The lines that the User wrote stand in both.

The number at work at the same moment leaves out the time in which an agent waited for an answer of the User. A wait of one minute or less does not count as a stop.

## Which months

A month has a page if it has ended and has five facts or more. With less, there is no card. The day starts at midnight where the User is. Settings, Wrapped shows each finished page, and the months of the last year that can still be made.

A first count can take a minute, so no view waits for one. A month that is not counted has the mark `counting`, and the screen asks again every two seconds. The counts run one after the other, the newest month first, on a reader of their own. So no other page waits for them. The reader also measures the questions for the estimate. A month with too little to tell goes when its count ends. The home keeps the counts in memory, so they start again after a restart.

## Which agent, and what it costs

The Boss's own agent and model write the page. If that agent is signed out or cannot answer without tools, the next one that can takes its place. The card names the agent that gets the words, and no other one gets them after the press. If no agent can write, the card says which ones must be signed in. In the first seconds after a start, the home does not know yet, and the card says that it looks. After a minute without an answer of an agent, the next agent takes its place. If there is none, the card names the agent that does not answer. The question has at most 60 titles and 60 lines of the User, so a home with 5,000 Tickets costs the same as one with 80. The card shows an estimate from the length of the question. `tokens_beside_question` in the manifest of a driver holds what one question costs beside its own text.

## The screens

`web/src/lib/wrapped/player.ts` plays a page. It knows nothing about the home. It takes the finished page and the two pictures, so another page can use it with its own words and colors. `scenes.ts` draws the scenes, and `looks.ts` gives each month its own colors, extras and parcel. The fonts are Abril Fatface and Figtree.

`cast.ts` chooses who is on the page. The character of the person stands in front. The others are those of the Managers, and guests join in a home with fewer than five. Chance gives the order and the guests. The home saves the `seed` with the page, so a page keeps its cast.

Share gives one screen as a picture (`picture.ts`) or the whole page as a video (`film.ts`). The video opens with a present, and the staff jump out of it. Each page stands still for about two seconds after all of it has come, and longer if it has much to read (`seconds_for` in `player.ts`). The last page asks the viewer what their own agents would call them. On the page where a light finds one of the staff, the name comes only after the light has stopped. The browser makes both, and nobody gets them until the User sends them. A browser that cannot make H.264 says so. The first and the last screen say that a viewer can get one without Regular Staff. The words and the address are `INVITE` in `pictures.ts`.

## The iPhone app

It does not show this yet. It must show the same card in its sidebar, with the same words and steps, from `GET /api/wrapped`. The press sends `POST /api/wrapped/<month>`. The page must play full screen, with a tap for the next screen, a swipe, a close button, and the system share sheet for a picture and for a video. Settings needs the shelf of months.

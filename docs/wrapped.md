# Your month, wrapped

At the start of a month, a card in the sidebar offers a page about the month that ended. A press makes it in about a minute. The page is full screen: a cover, up to eight screens, the type of person that the month shows, and a last page. Each screen can become a picture to share. Nothing leaves the home by itself.

## What makes the page true

1. **The home counts.** `server/wrapped/data.ts` reads the month with fixed queries and makes a list of facts. Each fact is a true sentence, its values by name, and the scenes that can show it. A fact with too little behind it is not in the list.
2. **An agent writes.** `server/wrapped/recipe.ts` is the whole question: the voice, the scenes, the facts and some words of the User. The agent answers with JSON, and it uses no tools. It names a value, for example `{at_once.most}`, and never writes a number.
3. **An editor reads.** The same agent gets the draft again, as a sharp editor who sees it for the first time.
4. **The home checks.** `server/wrapped/logic/story.ts` refuses a number that the agent wrote, a quotation that is not in the facts, and a line that is too long. One repair is possible. A screen that still has a fault goes. If too little stays, the page is not shown.

The home fills in the values and saves the finished page in `wrapped_months`. A page stays the same when its Tickets go.

## Add or change a fact

A fact is one function in `server/wrapped/facts/`. It gets the record of the month and returns a `Fact`, or null if there is too little behind it. Add its call to the list in `month_facts`. The recipe, the check and the last page take it from there. A fact names one of the scenes that exist, so it needs a change in the web app only if it needs a new picture. Finished pages do not change.

Count only from the database of the home. The session logs of an agent are not a source, because Claude Code deletes them after 30 days by default.

## What stays out

`server/wrapped/logic/private.ts` drops each message and each title about health, money, mail, keys, family, religion, politics, holidays and sleep. This occurs before the question is made, so the agent does not see them. No fact tells when the User works or rests. The word list is English.

Some agents report the total of their session with each step, so the reading of a month is the difference between two totals (`token_counts_are_totals` in the manifest of a driver). The count holds each machine of the home. It leaves out sub-agents that a program starts by itself.

## Which months

A month has a page if it has ended and has five facts or more. With less, there is no card. The day starts at midnight where the User is. Settings, Wrapped shows each finished page, and the months of the last year that can still be made.

## Which agent, and what it costs

The Boss's own agent and model write the page. If that agent is signed out or cannot answer without tools, the next one that can takes its place. The question has at most 60 titles and 60 lines of the User, so a home with 5,000 Tickets costs the same as one with 80. The card shows an estimate from the length of the question. `tokens_beside_question` in the manifest of a driver holds what one question costs beside its own text.

## The screens

`web/src/lib/wrapped/player.ts` plays a page. It knows nothing about the home. It takes the finished page and the two pictures, so another page can use it with its own words and colors. `scenes.ts` draws the scenes, and `looks.ts` gives each month its own colors, extras and parcel. The fonts are Abril Fatface and Figtree.

`cast.ts` chooses who is on the page. The characters are those of the Managers, and guests join in a home with fewer than five. Chance gives the order and the guests. The home saves the `seed` with the page, so a page keeps its cast.

Share gives one screen as a picture (`picture.ts`) or the whole page as a video (`film.ts`). The browser makes both, and nobody gets them until the User sends them. A browser that cannot make H.264 says so. The first and the last screen say that a viewer can get one without Regular Staff. The words and the address are `INVITE` in `pictures.ts`.

## The iPhone app

It does not show this yet. It must show the same card in its sidebar, with the same words and steps, from `GET /api/wrapped`. The press sends `POST /api/wrapped/<month>`. The page must play full screen, with a tap for the next screen, a swipe, a close button, and the system share sheet for a picture and for a video. Settings needs the shelf of months.

# How to write the docs

The docs are at `/docs/` on the website. Each page is one Markdown file in `docs/`.

## Add a page

1. Write the argument first: one line for each section, in simple words. Read in order, the lines must make sense to a person who has never used Regular Staff.
2. Add the title to its group in `docs/list.mjs`. The order there is the order of the menu. If the first page of a group has the name of the group, it is the overview of the group: the name in the menu opens it.
3. Make the file in `docs/`. Its name is the title in small letters, with `-` between the words: `Write a good Brief` is `write-a-good-brief.md`. Start it like this:

   ```md
   ---
   description: One sentence that says what the page is about.
   ---
   The first paragraph is larger than the others. It gives the answer.

   ## A section
   ```

4. Run `node web/site/build.mjs` and commit the result in `site/` too.

The build also lists the page in `/sitemap.xml`, unless it is held. The build makes the menu, the list "On this page", the list "Pages that link here" and `/docs/all.txt`, every page in one text for the AI tools that look for one. The Ask AI button does not use that text. It asks the AI to read `/docs/` and open the pages that it needs.

In a guide, start the heading of a step with its number: `## 1. Ask for the change`. A quotation (`>`) looks like a message that you write in the app. A link to a `.dmg`, `.deb` or `.rpm` file, alone on its line, is a button. A Linux link names one released version, because the "latest" address of GitHub is always the Mac release. When a reader presses it, `docs.ts` asks GitHub for the newest Linux release, and uses the written version if there is no answer.

## Link to a page

Write the title of the page in the text: `[[Review]]`. To use other words, write `[[Workers|Worker]]`. In a table, write `[[Workers\|Worker]]`. The link shows the description of the page when a reader points at it. The build fails if the page does not exist. To link to the rest of the website, write `[privacy page](/privacy)`.

## The list of services

The page "What you can connect" gets its numbers and its lists from the catalog of the app, `server/connections/catalog/services.json`. A mark such as `{{all}}` shows where a part goes, and `services.mjs` fills it. After a change to the catalog or to `shown.ts` beside it, build the website again.

## Rename a page

Change the title in `docs/list.mjs`, the name of the file and each link. Then add the old address to `MOVED` in `docs/list.mjs`. The build writes it to `site/_redirects`, and the website sends the old address to the new one.

## Hold a page until its feature is out

Put the title in `HELD` in `docs/list.mjs`. The website then has no trace of the page, and a link to it is plain text. When a person with the newest `staging` can use the feature, take the title out and build again. Each page can go live alone.

To see the whole website with the held pages, build a copy in a folder outside `site/` and open it with a static server that serves `/docs/review` from `review.html`:

```sh
node web/site/build.mjs --preview "$TMPDIR/website"
```

## Check a claim

A page is true for `staging`. It goes live when a person with the newest `staging` can do what it says. A page for a feature that nobody can see yet stays in `HELD`.

1. Get the newest `staging`: `git fetch`.
2. Read its code, for example `git grep "Save for later" origin/staging -- web/src`. Use the words that the screen shows.
3. Where you can, do the thing in an app that runs `staging`.
4. If two pages say the same thing, let one page explain it and let the other link to it.

Look at the page at computer and phone size, in dark and light.

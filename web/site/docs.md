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

In a guide, start the heading of a step with its number: `## 1. Ask for the change`. A quotation (`>`) looks like a message that you write in the app. A link to a `.dmg` file, alone on its line, is a button.

## Link to a page

Write the title of the page in the text: `[[Review]]`. To use other words, write `[[Workers|Worker]]`. In a table, write `[[Workers\|Worker]]`. The link shows the description of the page when a reader points at it. The build fails if the page does not exist. To link to the rest of the website, write `[privacy page](/privacy)`.

## Hold a page until its feature is out

Put the title in `HELD` in `docs/list.mjs`. The website then has no trace of the page, and a link to it is plain text. When the feature is released, take the title out and build again. Each page can go live alone.

To see the whole website with the held pages, build a copy in a folder outside `site/` and open it with a static server that serves `/docs/review` from `review.html`:

```sh
node web/site/build.mjs --preview "$TMPDIR/website"
```

## Check a claim

A page is true for the version that people can install now, not for `staging`.

1. Find that version: `gh release list` shows the newest `server-` release that is not a draft. The commit is in its name.
2. Read the code of that commit, for example `git grep "Move to backlog" <commit> -- web/src`. Use the words that the screen shows.
3. Where you can, do the thing in the installed app.
4. If two pages say the same thing, let one page explain it and let the other link to it.

Look at the page at computer and phone size, in dark and light.

# Self-improving staff

Regular Staff can remember how the User judges work, so that agents do not make the same mistake twice. The memory is [GBrain](https://github.com/garrytan/gbrain), which runs beside the server. The home downloads it when the User turns it on. It is off until the User sets it up. No screen shows the pages of the memory. Settings can show words that the memory could not file.

It learns from finished work. The next Workers get better guidance from it, and nobody has to do anything.

Every home shows the page in Settings. An update keeps a saved choice. Each agent start carries the saved memory choice to its machine. With memory off or unset, new homes get the problem list instructions. With memory on, the next start removes only the unchanged section. Missing information leaves existing files alone. Logs stay on disk. Turning memory off does not put the section back into an existing file.

## How it learns

Panels replaces recognized secrets with `[secret removed]` in its copy of conversations, finished work, guidance edits and proposal text. It does this before a model reads the work. Pasted text uses the same copy. The original in memory also uses that copy. The memory keeps text from proposal files. The small model picks the files that give context to each point. The filter finds the usual labels and forms, not each one: for example, it does not look for labels in other languages, PIN numbers, recovery codes, a value under 8 characters, a value before its label, or a value in the arguments of a command without a label.

Agent and learning writes use the same local rules. They apply to the input of each GBrain command, also of a new one, except the commands that GBrain itself marks as only reading (`READING_COMMANDS` in `server/memory/commands.ts`). GBrain also screens remote page writes with `secrets.on_write` set to `redact`. If an upload needs a change, the agent must remove the secret and start the upload again so that the checksums match.

```
Ticket is Done, or a day ends
  └► cleaned note and original     a small model extracts points and Panels copies the words
       └► all pages               the Writing model ingests them with GBrain skills: topics, taste,
            │                     projects, the lessons of a stage and the page above them
            └► guidance and questions   only if a Worker must act differently or a point is firmer
                 └► a version of the Worker type                 new Tickets get it from Regular Staff
```

- **Full text.** Notes, originals and pages retain health details. The memory excludes recognized credentials. Pictures, fonts and packed data in proposal files keep their placeholders. Previously removed text cannot be recovered from filtered imports.
- **The note** in `sources/notes/` is the raw file that the filer reads. It has each quote of the User in order, with its stage, model and date, what the message answered, and the context. A finished document can have a note even when the User wrote nothing.
- **The reader** is the first agent that sees the work. It gets each message of the User whole, about 16,000 characters at a time, and a longer message alone. It copies out what the User said, with the context: what it was about, and what they answered. Text that the User pasted is context of their words. No code checks this. It does not say what the words mean. The filer decides that with GBrain's skills. If Regular Staff finds the words in a message, the point names that message. If not, the point keeps the words as the model gave them, with the context.
- **"Do not save this"** works as in GBrain: "A chat-only instruction suppresses capture for that message without changing the standing setting; do not save the chat-only content as a preference." The reader gets this rule and names the messages, and the lines of agents that tell their content again. What agents wrote after such a message, up to the next message of the User, belongs to it. Regular Staff leaves all these lines and their files out of the note, the original and the filing. The next message stands there without the context that the reader gave, because that can tell the content again. No list of words decides this. If a Ticket gets a new result, the reader looks again before the original is saved. A private thing without such an instruction is saved like all others.
- **Scope and certainty** travel with the words, the date and the context of each point.
- **The original** is stored next to the page as raw data, which no search finds: the conversation without tool steps, each proposal of each round and its text files. Regular Staff opens it as its search opens conversations: The Boss reads each one, a Manager reads its own and those of its Tickets, and a Worker reads none. The page itself is open to all.
- **The filer** can read the pinned GBrain schema at `docs/GBRAIN_RECOMMENDED_SCHEMA.md` through `read_skill`. It reads GBrain’s resolver and uses the skills it selects. The ingest gate decides what to keep from each result and its text files. A topic can grow across Worker types. The source of a document stays distinct from a preference of the User.
- **Links, examples and enrichment** go through `idea-ingest`, `media-ingest` and `enrich`. The agent in the conversation can open a link with its existing access. The item for the filer includes the reply after a link. The filing agents (after work, meetings and voice notes) have their web tools on so they can open links, save read source text with `put_page` and `put_raw_data`, and enrich people and companies.
- **Preferences and project decisions** can go to `taste/` and `in-projects/`. The filer gets the project names and addresses. GBrain supplies its own inbox for uncertain cases.
- **What a message answers** comes from one place (`server/memory/learning/answered.ts`), and the note and the filing agent get the same text. It has the newest three texts that agents sent to the User since the last message of the User, with their questions. If there is none, it has the newest three texts that the agent of the conversation wrote there. The line directly before the message comes too, because the User can read the whole conversation. Each text says who wrote it and if it was for the User, and the newest one for the User gets the most room. A filed proposal is one of these texts to the User, until an agent writes again after its decision. Panels keeps the text of each filed proposal in the event `proposal_filed`, so that a later message can be matched to it. No page and no history shows the text from there. An older event has no text. Then it is the approved or sent back text that the Ticket keeps, and only for the last filing of that stage. If neither has it, the line says that the text is not kept. If somebody edited the text later, the line has the filed text and says that the Ticket has a changed one. For a remark with a decision, it is the decided proposal. The first messages of a day can answer a text of the seven days before.
- **Each text stays in its own part of the page** (`server/memory/learning/page_parts.ts`). The messages of the User of each note also stand whole in the table `learning_notes`, with the text that each message answers.
- **Page access** uses GBrain’s write contract. The filer can read other notes and recall facts. It gets the error if a read fails. For long pages the reader follows the cursor and checks the revision, byte counts and digest.
- **Proposal pages** contribute text before memory splits long results. The reader follows HTML rules for omitted tags. It includes hidden tabs, closed details and nested documents in `srcdoc`. It keeps text values and button labels, excludes hidden and password inputs, and separates adjacent labels. Scripts and styles stay out of memory.
- **Words added by scripts** come from a fresh offline Chromium sandbox. It shares the viewer’s local resource policy and temporary storage and cookie behavior. A snapshot includes frames, shadow roots and current field values. The reader adds only text without a matching copy in the source. It never clicks or contacts other sites. If Chromium fails or is absent, only source text remains. Words drawn as pixels, supplied only by CSS or added after the snapshot by a timer, interaction or network response can be absent. The usual secret filter still applies.
- **Earlier HTML requests** resume automatically, including requests set aside after failures. The reader checks the filed copy against the queued result, or uses the complete queued page or saved original. If no complete matching copy remains, it skips the fragments because they can start inside code. Other pending items continue.
- **Recovery** keeps unfinished items with the note. A retry sends pending items again. A request to forget is finished when no active copy is left or when only the User can finish it. Each completed batch saves its progress. The queue keeps a fingerprint of the last text of each result that it took for filing, so a revised result is filed also after a stop or a waiting read. The server can still recover an old snapshot left by an interrupted update.
- **Lessons not used** shows the User words that the memory could not file after the last try. Existing records keep their reasons. Settings hides these records and waiting work while the memory is off.
- **Stage evidence** lives next to the copy of the active text. When the evidence applies to a stage, the filer also keeps a lesson in `lessons/<type>/<stage>/`. The lesson gives the date, note and version. It distinguishes a finished result from a remark by the User. The topic and lesson link to each other.
- **The weight of a point** comes with the lesson. Its first sentences say the point, how well founded it is and from where, and how much it matters to the User if the work shows that. Most counts what the User said firmly or again, then what several works show, then one case. The finding of an agent alone counts least. The writers get each page as it stands (`server/memory/learning/page_check.ts`). An exact quotation is never the test. An older lesson does not name its weight, so the model reads it from the words, sources and dates. If the top of a page claims more than the evidence below shows, the evidence counts. No code checks this, and any agent can write a line with "Source: User" on a page. The model can believe a line that is false.
- **The page of a stage** is `guidance/<type>/<stage>/evidence`. The filer updates it in the same run as the lessons below it. It is the state of play for the stage: the points and the patterns across the lessons, with how well founded and how important they are, and no quotes. GBrain's skills and guides say how to write it. The filer starts from the page as it is, so a correction by hand or by an agent stays. Any agent that can write in the memory can change this page, and the next rewrite of the guidance uses it.
- **Several Tickets at the same time** can change one page. GBrain refuses a save on an old revision, and the filer reads the page again. Regular Staff adds no queue for this.
- **When the guidance is written again.** At the end the filer names each stage page that it changed, and says if a Worker must now act differently or if a point got firmer. A point gets firmer when it stood on one case or one remark, and the User says it again or it holds in one more case. The filer then updates each stage that has the point, not only the stage of the new remark. Only then the Writing model writes the guidance and the questions, from the whole page of the stage with its timeline. One more example of a point that is firm already, a weak finding or better words do not start it. If the filer saved such a page and stopped, or did not say, the guidance is written again. A hand edit that invalidates a waiting draft queues its replacement.
- **Lessons that change without the filer** come from Add past work, Take back and the weekly join. The filer then gets one item for each stage, with the names of the lessons, and updates the page above them.
- The writer uses the weight of each point to choose what goes into the guidance, but the guidance does not name the weight.
- **The guidance** is one paragraph of 80 words and at most five questions. An answer that is longer is asked for again, and the second one can have 90 words. Each point is a rule for the next work, and it does not name the work that it came from. The writer gets the current understanding, framing, hard facts, edits by the User and the models that do the stage now. The User’s sentences and locks still apply. The model advice and Manager writers keep their separate schedules and input limits.
- **What the User lets an agent do** is a lesson like each other one, with its width. It can stand in the guidance and in the text for the Managers. If the writer has nothing left to write two times, the learned text leaves, and only what the User wrote in it stays.
- **Each text goes into use by itself**, also the first one of a stage and one that takes a limit away. Each is a version in the history, so the User can go back. Only three things hold a text: a lock, an edit of the User and a version that the User went back to. For the last two, Settings shows the text with "Use it". The press sends the text that the page shows. If the memory wrote a newer one meanwhile, nothing changes and the page shows it. When nothing holds a waiting text any more, for example after an unlock or an update, the learning puts it into use at its next look (`use_free_guidance` in `server/worker_settings/service.ts`).
- **The rules of today** stay beside the first paragraph: commands, places and rules of the system, what the stage must deliver, where it ends, what it must not do, safety rules, needed checks, and standards for the evidence. All other lines are advice, and the paragraph says the part that matters.
- **The first text also makes the rules shorter.** One short rule can take the place of several old lines, at the place of the first one. The writer names the old lines by number. The server keeps the old lines if the new rule saves fewer than three words, or if it misses a number, a link, or words in quotes or backticks. A line that the User wrote stays word for word. No code checks that a new rule means the same, and the version before keeps the old words. While such a text waits, Settings shows each shorter rule with its old words below it, the lines that the new text says in its own words, and the lines and review questions that go away. A later text changes no rule. It can only take one away, as the next point says.
- **A later text can take a line that stayed away** only if the User took it back for all work of the stage, or if several works show that it no longer holds. If in doubt, the line stays. The writer names the line and the lesson. The server checks only that the current understanding links that lesson. The text goes into use by itself, and the reason of the version quotes the line that went away. A line that the User wrote by hand stays. A locked stage keeps all lines, and the new text waits. The writer sees lines without secrets, and the server copies them from the text itself. Going back to the version before brings a line back.
- **Going back to a version** puts back its paragraph, hard facts and questions, and what is locked stays. The next text for that stage then waits for "Use it". After that press, later texts go into use by themselves again. It makes no page, because it has no words of the User. [Open Tickets follow](worker-types.md#go-back-to-a-version).
- **A text against an edit of the User waits.** It leaves out a sentence that they wrote, or it brings back a sentence that they removed. The model gets one more try first. Then the text in use stays, and Settings shows the new one next to it with the reason and "Use it".
- **How the User wants to be worked with** is one text of 50 words for The Boss and all Managers (`server/memory/working_text/`). Workers do not get it. The middle model writes it from the pages of each type in `taste/` and `how-we-work/`, without the links and the project pages, on the day after one of them changed. The writer also gets the skills that The Boss and the Managers read, and writes only what is new. If nothing is new, there is no text. An answer that is longer is asked for again, and the second one can have 60 words. The first text waits for the yes of the User, on [a card in Review](review.md#the-first-text-on-how-to-work-with-the-owner). If the User changes it there, only their changes count as their own words. Each later text goes into use by itself. Then only a lock, an edit of the User or a version that the User went back to holds it, as for a stage. If the User takes the text away, each conversation that ever got it hears once that it does not count any more. The text must make no rule from one case. Only the words of its instruction hold that, because nothing checks the meaning.
- **An edit in Settings** reaches new Tickets at once and makes a page with the text before and after. The agent does not put back what the User removed. It keeps the User's own sentences. An edit by an agent makes no page.
- **What slowed the Worker** is a short list on each finished Ticket. It uses the cleaned work in a separate question with up to five results. A failure here does not stop filing. It never goes into the memory.
- **Each Sunday** the agent uses GBrain’s concept synthesis skill to join related pages. On the first Sunday of a month it also follows Phase 5 of the skill: it tries a few clusters, reads the result itself and then does the rest. Each removed page has a copy under `_merged/`, and `restore_page` brings it back for 72 hours.

The work stands in the table `learning_work`, one row for each piece, and runs up to four different finished Workers at a time. When one finishes, the next can start while the others continue. A Ticket does not know about it, so nothing here holds back Done. A failed piece tries again after 1 minute, 10 minutes, 1 hour and 4 hours. Then it is set aside, and Settings shows "Try again". This tries only that work, and starts no night. At a usage limit or a login that ended, the work waits 15 minutes and uses no try, for however long that lasts. This also holds for a picture, a meeting, the missing links and a page from a connected account. Another account, agent or model ends this wait at once. Work that finished before the memory was on is not read.

What the User writes in a Ticket after it is Done is read once more at the end of that day, if the memory knows the Ticket. The note of the Ticket then changes. A Ticket has one note, also when its first filing failed. The day of a Manager counts also when the Manager was settled or archived on that day. A deleted Manager stays out.

A Ticket can work without the memory: the switch is in its menu, or `without_memory` in the CLI. Its Worker cannot use the commands, and no pages come to it. It still gets the guidance of its stages. The memory still learns from that Ticket.

## Add past work

Use a folder of finished work on the machine that holds it.

1. Run `staff memory preview FOLDER`. The home checks file names, sizes, counts, SHA-256 values, keys and passwords, note addresses and links. It does not compare the words of a remark with the messages. The preview lists skipped notes and reasons. It saves nothing.
2. Run `staff memory offer FOLDER`. A Worker can do this. The home makes the same checks again and saves a copy of the set. No Manager has to confirm it.
3. In Settings, the User sees the dates and counts, and can press **Add** at once. Only **Add** starts the load. A change to the original folder cannot change the saved copy. The server plans again against the current home when the User presses Add. The final counts show what entered. A Manager or The Boss can read the result with `staff memory report LOAD` and the ID from step 2.
4. **Take back** restores earlier page text and withdraws new pages. It keeps changed pages and just the notes their remarks need. An edited GBrain page also keeps its cited notes. Its text can stay after the link goes. Settings lists the titles that stayed. History and backups remain.

If Add or Take back stops partway through, the home keeps the unfinished work. The User can turn memory off even during a load. When memory is on, it checks again for missing models. If a model is gone, choose another one. Press **Try again** to finish. Until then, memory permits reads and pauses writes, learning and the night.

GBrain can keep link records after a normal page deletion. Regular Staff leaves these records to GBrain. Its default `get_links` and `get_backlinks` results omit deleted endpoints. Thus `filed_before` ignores a deleted guiding page. A retained page can still mention the old address in its text. A later load can reuse an empty address that the product took back. It cannot restore a page the User deleted.

If a remark needs a deleted page, the whole piece waits. Settings counts it among the pieces left out. A shared page can still take the other pieces. After a partial Take back, a new Add of the same checked set can replace missing remarks on withdrawn pages. It reuses the retained source note and completion record when they still match. It leaves edits on kept pages alone.

Take back queues the affected stages immediately. The text for Managers keeps its daily schedule. If the last lesson goes away, the filer updates the page of that stage, if there is one, and the text can change. This preserves the User’s edits and locks. Settings names the Worker type and stage. If text still waits for “Use it”, the same warning appears with the draft. The User must reload a draft opened before the warning. The withdrawal queues the work. The model runs when the queue reaches that stage.

The folder holds `manifest.json`, Markdown under `pages/`, one finished record per note under `learning/`, `talks.jsonl` and `links.jsonl`. The package can include GBrain topic and source pages. Cite the saved note in the page and include that pair in the link list. Only sources/notes/ holds the original notes. No guidance, access or settings transfer. Normal guidance rules apply.

The first switch second belongs to normal filing, as does the full local day for Managers. A reopened Worker uses the earlier note. A skipped note drops only its own remarks from a new page. The page stays out if it has no remarks left. Its summary can mention skipped work.

For a page based on an existing page, add `base_sha256` to that page’s entry in `manifest.json` under `files`. Use the lowercase SHA-256 of the UTF-8 bytes of the original `get_page` content in the default source, with the quotation fence removed as in `LearnedPages.current`. Keep all spaces and final newlines. GBrain can change Markdown on save. Read the stored text before editing it. The existing `sha256` and `bytes` describe the new file. Omit `base_sha256` for a new page or when the starting text is unknown.

A matching starting hash lets the whole updated page enter while preserving earlier remarks. Otherwise the current title and summary stay, missing eligible remarks enter once, and the report lists the page under "summary to look at". The key check reads decoded JSON fields. It cleans reply context and refuses a change to the User’s exact words.

The memory waits for active filing, makes a fresh verified backup and records the intended changes before writing pages. New work continues. Requests for memory get a short answer during the pause. A server stop pauses the load at a safe step. It does not count as a failed write. A restart continues preparation if necessary, repeats the same page requests and saves talks by note and source. After checking the saved remarks and links, one database transaction saves the completion records, exact words and result. After a failed write, the server retries once. A second failure reverses the additions automatically. If that fails, memory opens for reading only. Use **Try again** in Settings to finish recovery.

## Personal pages

On first start, including an existing memory or a restored copy, GBrain sets up its personal layout. The three forms live beside taste. A load of past work uses this same memory. Setup keeps existing pages. Its Codex target is an isolated folder inside the memory. It installs no hooks in agent sessions. Agents read `me/facts`, `me/voice` and `me/how-i-decide` for personal context. Examples are not facts.

## What an agent gets without a search

Regular Staff asks GBrain when a message goes to an agent. The same place does this for each Worker, each Manager and The Boss, for each agent program and each machine.

- **Project and topic pages** use the ranking and limits of GBrain. Agents get an instruction to search or query first and open the best match, even when no page comes automatically.
- **At the start and after a compaction,** GBrain chooses the pages that fit what is said, and its `context_pack` gives a card for each. A compaction in the middle of a turn counts at the next message. Only Claude and Codex report a compaction.
- **With each message,** GBrain chooses pages with `volunteer_context`. It sees the context that it already supplied.
- **The text on how to work with the User** comes first at the start and after a compaction, and once more when it changed. It comes from the database of Regular Staff, so it comes also when GBrain is slow. An agent that reports no compaction gets it again after a day. It follows the switch "At the start", and nothing comes while the memory is off. If the User takes the text away, the agent gets one line that the old one does not count.

GBrain chooses by names and titles, without a model. It sees the last 4 turns, and after a compaction the last 20. For a Worker step it sees the title, the Brief and the decision notes, but not the guide, whose capital letters hide the names of the work. A notice from Regular Staff and a slash command bring nothing with them.

The text goes beside the message with the mark "From the memory" and says that it is data and that nobody says it. Its row in the chat is from Regular Staff, never from the User, so the notes can leave it out: `memory_pages` in the row holds the number of pages. Team and Full show a closed line that opens. It says "The memory added how to work with you" for zero pages, "The memory added 1 page" for one page, or the page count for more. Focus hides it.

**Text from outside does not come by itself.** Any person can write a mail or a message. GBrain keeps each account, link and Mac source apart from the memory's own notes. It chooses pages only from the own notes, and what it reads in a mail stays with that mail. So mail, Slack, calls, events, posts, messages and contacts come only with a search. An agent that found such a page can save a note from it, and that note can come. `package_proof.ts` checks this with each GBrain version.

Settings has one switch for the start and one for each message. Both are on from the start. With both off, agents can still search. If GBrain is off, the server does not even read the conversation. If it is broken or slow, the message goes without the text. The limits are those of GBrain's own hooks: 0.8 seconds for a message and 1.5 seconds for a start. If only the cards are slow, the agent gets the short list of pages.

## The setup

Settings → Self-improving staff has one row before the setup, and the card in the sidebar opens the same setup. It has six steps: what they get, what it learns, two models, the accounts, search by meaning, and Turn on. The accounts and search can be skipped.

- The server keeps the step and the choices, so the owner can leave and come back on another device. Nothing is read before Turn on.
- At Turn on, each chosen model gets one short question from the server and one from GBrain, also when both are of one agent. If one does not answer, or GBrain does not start, the memory goes off again and the page says why. It names the agent. The next change of the owner clears that reason, and a restart of the server does too.
- After the first good start the setup is over, and the page shows the settings.

## What The Boss can do

The Boss can turn the memory on and off and change its settings. The server refuses these changes from Workers and Managers. `staff chief changes` lists each change by The Boss. `staff memory COMMAND --help` lists the fields of each command.

| Command | What it does |
| --- | --- |
| `memory on`, `memory off` | The switch "Learn from my work". Off keeps what is saved. |
| `memory choices` | Shows the state, the choices and the models. With options, it changes only the choices that you pass. A model is `AGENT[@ACCOUNT][/MODEL]`, for example `claude@Work`. |
| `memory try-again`, `memory lessons-not-used` | The buttons with these jobs in Settings. |
| `memory voice`, `memory chats FILE` | Save a voice note, and check or import old chats. |

Only the User can do these things, and the server refuses them from every agent:

- Choose which accounts, links, channels, calendars and Macs the memory reads, or archive a source.
- Add a load of past work, or take it back.
- Answer a claim.
- Change, lock or open the text on how The Boss and the Managers work with the User, or use a text that waits.
- Lock or open what the memory learned for a Worker type, press "Use it", or go back to a version.

The first time, choose two models and the time zone with `memory choices` before `memory on`. The key for search by meaning comes from a file or from stdin (`memory choices --search-service SERVICE --search-key-file -`). It goes to the home on the path of the service calls, so no record of commands keeps it. Voice notes and old chats go the same way, in parts, because they can hold a password before the home cleans them. The home then works on them in the background, and the command asks for the result until it is there. So the time limit of a call through a machine does not end them. A new sign-in still needs a person.

## How it runs

```
agent ── staff memory ──► server ──► GBrain server ──┐
                             │        job worker ─────┼──► Postgres
                             │        the night ──────┘
                             └◄── a question of GBrain, answered by the agent of the owner
```

- The server starts three programs when the memory is on: Postgres, one GBrain server and GBrain's job worker. They listen on this machine only. A program that ends starts again. With the memory off, none of them runs.
- Workers, Managers and The Boss share a GBrain connection for the User. It has read and write scopes, shared reads and writes to the default source. On upgrade GBrain renews existing grants without folder limits. The same commands work on personal pages, taste and source notes. Original conversations keep their access checks.
- GBrain lists the commands this login can use. The package proof compares them with `AGENT_COMMANDS` at each upgrade, and the reading ones with `READING_COMMANDS`. That is the only list of them. The input of each other command is cleaned. The Memory settings let the User enable reading GBrain skills and asking for setup advice. Both start on. The filer also reads the installed skills directly when sharing is off. Each login caches its command list until GBrain restarts after a settings change. `episode_query` is not on that login. Regular Staff adds it, as the part on the agents of the memory says. Wakeshift remains off. Panels returns GBrain's answer for each command it sends.
- **Save during chats** in Settings → Self-improving staff starts off. On selects GBrain’s `memory.auto_writeback salient`. Every agent program receives the same reminder to follow `get_memory_settings` and the shipped skills. A message with a chat-only instruction, such as "do not save this", is not saved, also not by the reading after the chat. “Do not save this chat” covers the whole Worker conversation or the current day with that Manager or The Boss. The later reader skips the whole unit if any part contains that request. For either request, agents use `forget` to withdraw only facts first saved from the specified message or chat. Facts from other messages and chats stay. The withdrawn text stays readable on the page and in its history, even if it is crossed out. The conversation and old backups can still hold it. Agents edit only the relevant additions on other pages. They use `delete_page` only when the creation result, current content and history show that a standalone page came entirely from that chat and holds no facts. These instructions depend on the agent recognizing the request. What the User calls private, off the record or only for the agent is saved as GBrain does it: as a private fact, or as a page with `visibility: private`. Each agent of the home uses the login of the User, so it can find these too. The switch is independent of page suggestions and learning after work. An agent can miss a signal. Recall before saving and update the existing page. GBrain skips eligible exact automatic duplicates, but explicit saves, simultaneous writes and paraphrases can repeat.
- A correction of the User is filed the normal way, as what they said: `remember` with `replaces` for a changed fact, `forget` to withdraw one, or an edit of the page where it belongs. This is also so when they say "always" or "never". There are no rules: GBrain's `correct` makes a standing rule, so no agent gets it, also not one of the memory. This differs from GBrain, and the User decided it. Nobody has to approve a correction, and nobody opens a terminal. Agents keep receipts, IDs and commands of the memory out of their messages. If rules ever load at the start of a session, each one must come with a permission prompt first. `forget` withdraws a fact from active recall. History and backups can retain it.
- Use `get_versions` and `revert_version` with the version ID to undo an edit. Use `delete_page` and `restore_page` to remove and recover pages. GBrain keeps a deleted page for 72 hours, and older versions of a page in its history. Add past work also tracks its queue, source files and subsequent edits across pages. GBrain has no single undo operation for that load.
- After a sudden stop of the machine, searches and saves work again within seconds. The job worker waits up to a few minutes, because GBrain keeps the lock of the old one that long.

## The night

GBrain's own night, `gbrain dream`, tidies the pages. It starts at a quiet moment between 01:00 and 05:00 in the time zone of the owner. A moment is quiet when no agent works. If no moment is quiet, the night starts at 05:00. If the home was off, it starts when the home is back. A night that a stop cut short runs again. Searches and saves work during the night.

GBrain counts the failures of a step and stops asking after three in a day. The page then shows "Try again", which clears that count.

No night starts while an account of the memory is used up. A night that meets a used-up account counts as not finished, and runs again when the account has room.

## The claims of the night

A claim says who believes what, and how sure they are. The switch "Suggest claims" in Settings is off at first, and GBrain then skips the step and uses no tokens for it. With the switch on, the night reads new and changed pages of the types in `CLAIM_PAGE_TYPES` (`server/memory/brain/claims.ts`): email, Slack, iMessage, conversations, meetings, people and companies. The notes, the lessons, the taste and the guidance are not among them.

- Shared work runs once on the default source. Each active connector runs GBrain's extraction, fact and emotional weight phases. X, Quo and Circleback use folders, so they also run the file and background phases from GBrain's source list. The claims switch adds claim suggestions to each account. Archived sources skip the night and the claims list.
- A claim counts only after the User accepts it. They wait on [one card in Review](review.md#the-claims-of-the-night). Only the User can judge them, and no agent.
- The words of a claim stay in GBrain. The database holds one row, `waiting_claims`: how many wait, the newest one, since when, and the skip.
- The claims are read beside the other work, after each start, change and night, so that many of them hold nothing up. One call gives the titles of all pages of a source.
- An answer leaves the card at once, and the server gives it to GBrain in the background, one after the other. If it fails, the claim comes back with "This did not work. Try again.", and the log keeps GBrain's reason. If its page is gone, the card says so, because then the User can only reject the claim.
- A stop drops the answers that GBrain does not have, and those claims wait again. The one that runs ends first. GBrain loses a claim if an accept is cut off or its server ends meanwhile, so an answer and a restart of the server take turns.
- With the switch off, the card goes away. The waiting claims stay in GBrain and come back with the switch.

## What the agents of the memory can do

Claude and Codex answer in an empty folder without the User’s settings or personal skill catalog. Readers and stage writers get no memory tools. Agents that file notes, join pages or remove ideas can list the commands of GBrain, run each one or read a GBrain skill. They have the same commands as Workers, also raw data and the return of a deleted page. Agents that file notes, meetings or voice notes also keep their built-in web tools (`WebFetch` and `WebSearch` on Claude, live `web_search` on Codex). They still have no shell and no file tools.

**Episodes** say what failed, what fixed it and if it happened again. GBrain keeps them by itself for 30 days (`docs/guides/engineering-episodes.md` in its guides). Workers, Managers, The Boss and the agents of the memory read them with `episode_query`. Regular Staff runs it with the program of GBrain (`server/memory/brain/episodes.ts`), because over MCP GBrain wants named readers and then stops keeping episodes by itself. GBrain records its own commands on the home. It does not record the tests and commands of a Worker.

To check a new Codex version on Linux with Bubblewrap, set `CODEX_TEST_BINARY` to the absolute path of the native executable. Run `scripts/dev npm --prefix server run test -- drivers/codex/runtime/adapter.test.ts --testTimeout=60000`. The test checks the catalog and tools at a local stand-in. Without the binary it checks only the launch options.

## Which agent answers

The User chooses two models at setup. Settings also has separate choices for Writing and Helpers. GBrain uses Notes for utility and Memory for reasoning. Writing starts with the newest middle model of the Memory agent, also when Memory uses another one. Helpers start with Memory. So the starts are Haiku for Notes and Sonnet for the rest with Claude, and Luna for Notes and Sol for the rest with Codex. GBrain itself starts Writing with Opus for Claude. A person can choose Opus or Astra, and a saved choice stays. Writing files topic pages and writes stage summaries and guidance. The night uses Memory for patterns and synthesis. It names that model in each job, so the subagent fallback uses zero tokens. Writing also answers think requests and refreshes pinned questions. With automatic thinking off and no pins due it uses zero tokens overnight. GBrain budgets 8,000 input tokens and allows 8,192 output tokens per pinned answer by default. Each choice can use a different agent on the home machine. The small model reads the work for the notes (the row "Notes"). The Memory model joins and removes concept pages, repairs links between pages and writes the advice on models (the row "Memory"). Claude and Codex have the newest models of a family filled in, so a new model takes over by itself. The families stand in the manifest of each driver. GBrain asks both programs through the private address of the server. Up to four questions of the memory can run at once across the home. Waiting Workers take turns. Only three agents can hold tools at once so that GBrain can still ask a question.

A Worker can keep a raw source by creating a source page with `put_page` and attaching the original with `put_raw_data` using the page slug, a provider name and the data. Use `get_raw_data` to read it. Raw work conversations keep their own access check.

A Voyage key also sends saved pictures to Voyage for visual matching. GBrain imports the file and links its subject page to it. To find a picture with words, use `query`. GBrain sees from words such as “show me photos of” that a picture is wanted, and `cross_modal` set to `image` or `both` asks for it. To find a picture with a picture, use `search_by_image` with the bytes of a PNG, JPEG or WebP, or with a web address. Use `get_backlinks` on a match to find the subject and the original. Without a compatible key, search the descriptions by text. Combined image and full-text indexing remains off. The import copies the picture into the pages folder. When an original goes away, `gbrain delete --purge` removes its page, and Regular Staff removes the copy.

If the agent goes away or the owner switches its model off, searches and saves go on, because they need no model. No night starts, and the page says why. The night runs when the two models are there again.

An agent that is signed in on another machine only cannot answer. The questions run on the home machine, in an empty folder.

Each choice can name an account of its agent, with the same picker as elsewhere. All work with that model then runs on this account: the notes, the filing, the night, GBrain's own questions, the check in the setup and the list of models. The first start after the update saves the previous account for each unnamed choice. If an account disappears, learning waits for a new choice. Searches and saves still work. The account is looked up for each question, so GBrain needs no restart for another account. `Memory` compares the accounts in use at each change of the server. If one is new, a start, a failed night, the learning and the failed meetings are tried again at once. The memory never changes the account by itself.

GBrain has no accounts of an agent: it has one key for each provider. So this choice belongs to Regular Staff alone.

At a usage limit, the server gives GBrain the answer 429, and GBrain waits and tries again. For a login that ended, it gives 401, and GBrain stops at once. GBrain counts each 429 as a try of its own job, so a long limit ends the job. When there is room again, and before each night, the server sends the jobs that ended like this back with `gbrain jobs retry`. GBrain does not do this itself.

`AgentAnswerRefused` (`server/drivers/core/question.ts`) says if an account is used up. Claude Code gives fields for this in its stream, and they count before its words. `codex exec` gives only a sentence. `MemoryAgents` keeps which model of which account is used up, and when it resets. Settings then shows the sentence of a chat for it. While it is used up, one short question goes to it every 15 minutes, or at its reset if that is sooner. When it answers, all waiting work starts again, in the same way as for another account. A restart forgets this, and the next question finds it out again.

By day, GBrain asks the small model one question for each page that the learning or an account saved, to read its facts. Pages an agent saves can now also trigger fact extraction. For agents other than Claude it is the middle model. GBrain's limit in dollars for this work counts only for its built-in database, so with Postgres there is no limit for a day.

The token count comes from GBrain's record and from our own count of the agents that learn. It is not in the normal usage. It leaves out failed questions and search.

## The accounts that it learns from

The owner chooses them on the page of self-improving staff, or with "Learn from this account" on the page of the account in [Connections](connections.md). It is one switch in two places. The switch is the approval of the memory in Connections, and nothing else keeps a copy of it. An account that the owner connects from the page of self-improving staff is on at once. An account from the Connections page starts off. Only the User can change a switch. Off stops new reading, and the pages stay.

- The memory only reads. Its list of allowed tools and requests is in `server/connections/permissions/logic/built_in_scripts.ts`.
- The person chooses each Slack channel. A Slack Bot starts with every channel that it is in. Direct messages are not read.
- If another person signs in to the account, its switch goes off and its channels are forgotten. A reading goes on only with the sign-in that it began with. If a service does not say who signed in, each sign-in counts as a new person. The renewal of a login does not.
- A pasted key of Slack or X cannot read, so the page asks for a sign-in.
- Google Calendar starts with all readable calendars, including on accounts already on. The User can choose individual calendars in setup, memory settings or Connections. All refreshes the list on each reading, including hidden and shared calendars. Connections holds the login, so it lists calendars for the User instead of copying the login to GBrain's vault. GBrain keeps its original source for the main calendar and a separate source and sync position for each additional calendar with `--calendar-id`. Removing a choice stops new reads and keeps earlier pages. A failed calendar waits on its own. A refused login or account limit delays the whole account.
- Public links to videos, podcasts and blogs need no account.
- X charges for each post that is read, and possibly for the author of each mention. The screens name the charge for posts before a person turns it on. The first reading stops at 500 posts of the person and 500 mentions, and later ones read only what is new. Each one reads at most 500 of both, and the older rest comes at the next readings. Quo, Circleback and Fireflies name no charge for reading in their own documents (25 December 2026).
- "Off" for agents on the page of the account does not stop the memory. Only "Learn from this account" does.
- **All agents of the home can find what it read,** also a private Slack channel that the person chose and a private event. GBrain shows these pages only to its owner, so each login of the memory belongs to the owner.

**Archive or restore.** The User can pause an account with its learning switch and keep its pages searchable. Archive turns off the account and hides its registered sources, including calendars and channels it previously read. GBrain can permanently purge an archive after 72 hours. Restore makes those pages searchable again. The User turns learning back on separately. Restored public links resume automatically. The source list and archive state come from GBrain.

**Meeting drafts.** After Fireflies or Circleback syncs, the memory follows GBrain's meeting list by update time and slug. All Fireflies accounts use a full transcript registration. GBrain fixes this setting at registration. Earlier summaries stay searchable. A successful full sync turns off scheduled reads of the old source. If Fireflies refuses transcript access, the account shows the reason, keeps reading summaries and tries the full reader again on the next sync. Only the User can archive both registrations. Fireflies meeting IDs join earlier summaries to full recordings, even when titles change. The memory checks existing timeline sources before adding entries. The memory reads the whole source page, including every window, and gives the skills the reading commands for the draft. The private draft expires in seven days. A recorder page without a transcript waits for a new revision. Changed recordings need a fresh draft.

The User has enabled automatic filing after verification. This replaces the meeting-ingestion skill's per-meeting approval step. The memory checks the revision again and follows the skills `meeting-ingestion` and `enrich` as written, with all commands of GBrain. Each attendee gets a page, also a person that the agent is not sure of. The pages say what is unclear, and the question stands under Open Questions. If not even the meeting page can be filed, the draft stays without an end date. The memory asks again when the meeting or a person that the question names changes. The memory journals GBrain write receipts and checks the saved links before it removes the draft. A failed write can resume on the next sync.

Turning off learning for an account or archiving it also stops a filing that runs. The memory starts no further model run for its meetings and refuses the next read or write of the running one. A write that GBrain already has can finish, so a meeting can be half filed until learning is on again. The cursor, draft and journal stay, and the next sync goes on from there. A draft can expire after seven days, and then the memory makes a new one.

**How it reads.** Each minute, `server/memory_sources` looks for what is due and reads at most three places at one time. The times are GBrain's own: 5 minutes for mail, calendar, contacts and GitHub, 30 minutes for Slack, X and Quo, one hour for Fireflies, 6 hours for public links, and 10, 16 and 21 h on weekdays for Circleback. If a service says "slow down", its account waits as long as the service asked. The first reading of a large account can take hours. A stop ends it, and the next one goes on. After each failure the wait doubles, up to 6 hours, but a reading that brought something starts that count again. After a failure, the row of the account or the link says that the last reading failed.

- **GBrain never gets a login.** Its process has `door/` as its proxy, and a pass that opens one service of one account. The door gives each request to Connections, which looks at the switch and the list of allowed reads each time.
- GBrain has no reader for X, Quo and Circleback. `readers/` gives their new posts, messages, calls and meetings as pages, in parts, with days in the time zone of the owner. Each part is saved before the next one is read, so a reading that is cut goes on from there. The server keeps a part that GBrain did not take and gives it again, so X is not asked twice. A restart forgets that part.
- A meeting or a conversation that fails does not hold up the others. It is tried again after 1 hour, 6 hours, 1 day and 3 days. After that it is asked only when it changed at the service. The row of the account says how many could not be read. If three fail one after the other, the service itself has the fault, so the reading stops and goes on from there later.
- The same person at the same service is always the same source of GBrain. An account that somebody connects again goes on where it stopped.
- GBrain asks the small model one question for each new page, so a first reading uses tokens of the agent.

## Search by meaning

Without a key, GBrain searches by words. With a key of Voyage, OpenAI, Google or OpenRouter, it also finds pages that mean the same. Each service works with GBrain as it is.

**GBrain never gets the key.** With a key of OpenAI, Google or OpenRouter, it can also ask paid questions, list models and write out audio. So `search/search.ts` holds the key and opens a private address on this machine. GBrain has that address and a pass for it. Only a search goes on to the service with the key: embeddings at all four, and the sorting of results at Voyage. Every other request ends there with 404.

- A new key is checked with one very small search before anything is saved. A key that the service refuses, or an account without credit, changes nothing.
- If the service refuses the saved key later, the page says so and searches go on by words. The next good search clears that. A restart of the server forgets it until the next search.
- The first key and each change of the service send all pages to the service once, with `gbrain migrate embeddings`. Searches and saves work meanwhile. If it does not finish, each night tries again.
- A service that is away does not keep the memory off.

## iMessage and Apple Contacts

Both come from the one [iMessage connection](connections.md#imessage), as mail comes from the Google account. The owner connects the Mac once, on the page of Connections or of self-improving staff, and both pages show its state: connected, away or no access. Each source has its own switch, "Learn from iMessage" and "Learn from Apple Contacts". Both start off. A press on Connect or Allow on the page of self-improving staff also turns the switch on.

```
GBrain ──► local address ──► memory_sources ──► Connections ══► Regular Staff Messages Helper ──► messages, contacts
 (home)     (mac/door.ts)                                                 (the Mac)
```

- **The helper answers with GBrain's own code.** Regular Staff Messages Helper is built with HelperCore, the library of GBrain Helper, unchanged. So the memory gets the same answers and keeps the same pages, and macOS asks only for the one helper.
- **Reading gives no right to send.** The reader in the helper has no way to send, to change a contact or to open an attachment. "Allow sending" in Connections stays its own step.
- **All agents can read them.** The sheet says so before the owner connects.
- The server reads every 15 minutes. It asks nothing when the switch is off, the Mac is away or macOS gives no access. The first read takes 30 days of messages.
- Off stops the reads, and the pages stay. Disconnect does the same.
- **A source stays with its Mac.** GBrain takes the last 7 days of messages again at each read, and removes the pages of messages that it does not find. So a new Mac without the messages of the last week removes those pages. If macOS gives a group another internal name on the new Mac, its older days come twice. We did not check on real Macs if this happens. The memory learns from one Mac at a time for each source, and turning on another Mac turns off the first. Do it when Messages on the new Mac shows the last week.
- GBrain cannot change the address of the contacts, so the home keeps the address and the key that it has.

**Where this differs from GBrain's own setup.** GBrain expects its own app, which runs all the time on the Mac. Our helper runs once for each question. The address on the home is open only during a read of the server, so GBrain cannot sync these two sources by itself at another time.

### A home that used GBrain Helper

Before, the memory read with an app of its own, GBrain Helper. At the first start after the update, the home makes its chosen Mac an iMessage connection and keeps the switches. The pages stay, without a second copy. Agents can then look up older chats on the Mac under the permissions of Connections. Sending stays off. macOS ties an access to one app, so it cannot pass it on. The owner does this once:

1. Update Regular Staff on the Mac.
2. In Connections or on the page of self-improving staff, press **Allow** beside iMessage.
3. Press **Allow reading**. On the Mac, turn on Regular Staff Messages Helper under Full Disk Access.
4. For Apple Contacts, press **Allow names** and answer the question on the Mac.

If iMessage was already connected in Connections with **Allow reading**, steps 2 and 3 are done. When the update of that Mac holds and cannot go back any more, the Mac removes GBrain Helper, its data and its access by itself, but only the copy that Regular Staff installed. If GBrain Helper also serves another program, it stays.

## Pictures and documents

The small model gets the names and nearby words for PNG, JPEG, GIF, WebP, HEIC, HEIF, AVIF, PDF, DOCX, PPTX and XLSX files in messages to or from the User and in proposals that the User reviewed. It picks context files while it extracts the User’s remarks. A review without a comment can also identify the subject of the review. The pending points keep the file references and reasons. The note exists before conversion. A file that is already gone before this reading is skipped, and no page mentions it. If a picked file goes away between the reading and the filing, its page keeps one line that says so. If a file cannot be read yet, the remark is still filed, and only that file is tried again for the same page. A later reading of the same Ticket takes the waiting file over and does not wait for it. A later part of a long link that waits goes the same way (`waiting_parts` in `queue.ts`). If the later words ask to leave something out, the older note is read again first, and all its waiting parts go away. The filer gets at most 16 pictures of one file in one question. The remark is filed with the first ones, and the other pictures follow on the same page. A PDF with a password gets a line that says so. No agent opens HEIC, HEIF or AVIF, the formats of iPhone photos. So GBrain makes a PNG of the photo with the decoder that it uses for its own import, and Regular Staff makes it small enough for an agent (`server/memory/brain/photo_reader.ts`). The original stays as it is, and GBrain imports the original for the picture search.

The normal filer reads GBrain’s `media-ingest` skill and opens only the selected files. It describes them alongside the relevant remarks on the subject page and links people and companies in both directions. GBrain converts Office documents with `capture --file` in a temporary offline brain. PDFium reads a PDF (`server/memory/pdf/pdf.ts`), also one behind a link. From a link, the memory takes the words only. It comes with Regular Staff as the package `@hyzyla/pdfium`, so nothing must be installed. It runs in a process of its own, with an empty environment, 60 seconds and at most 1 GB for the file. Chinese and Japanese words also come out when the PDF does not hold their font. If the letters of a page are unknown, its text says that some words could not be read, and the agent sees the page. The agent reads the extracted text and supported pictures inside Office files. It also sees each PDF page that holds a picture or a drawing, or fewer than 40 nonspace characters. White areas and shapes thinner than 3 points are no drawing. The agent also sees a page with a table, because the text loses its empty cells. A table has lines in both directions, or three level lines with the same ends. A table without lines stays text.

Search finds the description, visible words, document text and a link to the work note when one exists. GBrain treats the media page as outside material. If the secret check finds a key or password, the page says why the original is missing, and the server removes a copy that it stored before. A secret that the reader misses can remain visible. Anyone who can read the page can open an original that the page links, with `staff file get` and the page’s link.

GBrain stores pictures with `files upload-raw --no-pointer` and documents with `files upload` in its local store. A managed checkout refuses raw sidecars for small documents. Worker cleanup leaves these copies in place.

## Files, backup and restore

Everything is in `data/memory`. The pages are in `pages`, the database is in `database`, and `logs` holds the last night.

- A [backup](backups.md) and a [move of the home](environments.md) hold only `data/memory/copy`: a database dump, the pages, media originals, the choices and the GBrain version. It omits the database password, login token and search key, so the owner enters the search key again after a restore. Panels keeps a copy only if GBrain can load it: GBrain takes over no database with unfinished work, so a copy that caught a save is made again, for up to three minutes. Only the moment when the copy starts to read the database must be quiet, so saves can go on. After a large import, GBrain can have unfinished work for many minutes, and there is no new copy until it ends. Without a new copy, the backup goes on with the older one, and the page names its day until the next good copy. A move of the home stops instead. One copy is made or read at a time.
- After a restore or a way back, the learning does all work again that ended after the time of the copy (`copied_at`). A note keeps its address, so it does not come twice.
- After a failed update, the live memory stays as it is, with each note from before the update. Only a restore that a person asks for loads the copy.
- An update prepares its backup while the home still runs, possibly hours before. So the backup of an update can hold an older memory than its database. After a restore by hand, normal filing reads work completed since the copy again, including imported pieces. The queue uses the time of import for this check. The original completion time or Manager day still sets the boundary for later words. The import report describes the original load. What agents saved themselves in that time is gone.
- Before a new GBrain version changes the database, the server makes `copy-before-update` and writes down that the change starts. If the owner goes back to the older release, or if the change was cut off, that copy goes back into the same folders. The notes from after the update are not lost: before an older release puts the copy back, it writes the newest database and pages to `data/memory/copy-before-going-back-<time>`. Nothing deletes these folders. If there is no room for one, nothing is put back and the memory stays off. `copy-before-update` also holds GBrain's own files of each mailbox and repository, because GBrain refuses files that are newer than its database. So it takes the size of the last backup copy of the memory, and of all these files a second time, until the next new GBrain version replaces it. In a test, 20,000 files of 5 KB took 16 seconds, and the memory starts after that. Before an update with a new GBrain, the running home checks that the copy fits on the disk. If it does not fit, the update stops and nothing changes. If the disk fills up later, the half-made copy goes away, the old database stays as it was, and the memory stays off until there is room. GBrain finishes saves that a stop cut off about two minutes later, and new saves can wait that long.
- A restored memory starts as a new GBrain installation that takes over the pages, because GBrain ties a page folder to one machine and one path. The outside sources go on there too. Their pages are in the database, and the copy leaves out their files.
- **Never open a copy on the machine where its home still runs.** The take-over removes the marks of the living home, which then refuses to save.

## What we change in GBrain's settings

**Installed skills beside the shared catalog.** Regular Staff activates the shared catalog with `--shared-skills`. In GBrain 0.60.886.0, [both skill commands](https://github.com/garrytan/gbrain/blob/95ac71fc894dd18ce35a1fd6c1d9b020b140b111/src/core/ops/skills-catalog.ts#L60-L134) select that catalog before they check `mcp.skills_dir`. The folder setting cannot supply the files that GBrain normally installs beside an agent. The shared catalog stays in charge of published revisions.

- When Memory skills is on and the login offers the commands, the ordinary `list_skills` adds installed skills missing from the shared list. A shared name appears once. Its published revision wins.
- For a plain name missing from the catalog, `get_skill` returns the installed text unchanged. The list also gives the paths of installed supporting files. For example, use `get_skill` with `{"name":"skills/conventions/brain-first.md"}`. For a guide outside the skills folder, pass its exact `docs/` path the same way. The guide reader returns the packaged text or says that the guide is not shipped. Only paths in the verified package are available.
- Source and revision requests and version 2 of the catalog go directly to GBrain. Regular Staff does not publish installed files to the shared catalog.

GBrain's list of claims in the night is off until the owner turns on "Suggest claims", and then reads only [some types of pages](#the-claims-of-the-night). Its reports about usage are off. It never updates itself. It keeps no archive of conversations. `server/memory/brain/brain.ts` holds the list.

**Facts and themes help agents find evidence.**

- When an eligible source note changes, GBrain queues fact extraction. An agent uses `recall` for facts. The result names the write in `provenance` and the note in `context`. After the past work importer verifies the file checksums, it removes the old `facts_backstop: "off"` line only from the note header it sends to GBrain. Existing notes keep the opt-out until rewritten.
- Regular Staff sets `dream.patterns.enabled` to `true`. Each night, `dream.patterns.source_slug_prefix` selects `sources/notes` in place of reflections. GBrain considers up to 100 recently updated notes from the last 30 days. It needs new evidence and at least three distinct origins. Without `raw_source`, GBrain uses a trailing six-digit hexadecimal hash when present and otherwise the address of the note.
- Search shows `provenance: generated` and `origin: derive:patterns` for themes under `wiki/personal/patterns/`. Open the page for `dream_generated`, the date and links to the notes. GBrain checks quotations by default. It sets aside quotes it cannot verify. An unquoted conclusion can still be wrong. Open the sources before relying on it.

## How a home gets the programs

`server/memory/release.json` names each file with its version and checksum. They come from the public repository [khushal-jagota/gbrain](https://github.com/khushal-jagota/gbrain). The skills of GBrain come word for word from its own source, at the commit of the program that we ship, with a checksum too. Each agent that works in the memory gets a copy. Our own few words for it are in `server/memory/learning/instructions.ts`. [Take in a new GBrain](../ops/runbooks/gbrain-update.md) says how to change them.

Postgres is a build of theseus-rs. We pack it again without the parts that we do not ship. The Mac files carry an ad hoc signature of their makers. A Mac accepts that, because the home downloads them itself and never through a browser.

The package holds only the address, the size and the checksum of one packed file for each system (`programs` in `release.json`). It is public, about 116 MB on Linux and 112 MB on a Mac, and it is made once for each GBrain version. A release build first downloads the file of its system and stops if it is absent or differs. While the memory is off, the home downloads nothing and asks nobody. A checkout has no `manifest.json`, so it has no memory.

At each start of the memory, `brain/programs.ts` looks for `data/memory/programs/<GBrain version>-<start of the checksum>`. If that folder is missing, it takes the packed file from `data/memory/packed-programs`, or downloads it to there first, and unpacks it. At 20 Mbit/s the download takes about 46 seconds.

- **The checksum in the package decides.** It is compared before anything is unpacked, for a download and for a file that was here already. A file that differs is deleted. The memory stays off, the page says why, and the running home downloads nothing again before a person presses "Try again". If the memory was on already, a restart of the home tries once.
- If the line goes away, the download continues from the last byte. After 5 minutes without data it stops. A home where the memory was on already tries again after 1, 2, 4, 8, 16 and 32 minutes, and then each hour. "Try again" and a restart try at once. A first turn-on that fails goes off.
- If a person turns the memory off, the download stops.
- **An update with another GBrain gets the new file before the old app stops,** when the update is prepared. After a failed download, the later checks for updates try again with the same waits as above. A press without the file is refused at once, starts a try and asks the person to update again in a few minutes, so messages go on during the download. After a file that differed, only a press tries again. `memory/backup.ts` is the door for this.
- A packed file stays as long as an app folder beside the installed app names it: the app before it, for the way back, and an update that waits. If one of them cannot be read, all files stay.
- **Nobody deletes or replaces a published file.** Homes with an older version, a way back and a restore need it.

- The files go to a folder with another name first. It gets its own name after the checksum was right and all is on the disk. So a sudden stop leaves nothing that counts, and the next start begins again.
- The server looks for 1 GB of free space before the download. If there is less, or if the disk fills up meanwhile, nothing stays, the page says so, and the server tries again each minute.
- The programs of an older release go away only after the new ones are complete. A release with the same GBrain has the same file, so an update then downloads nothing.
- A home that unpacked its programs from a package of 27 December 2026 never got the packed file. After a later GBrain, its way back needs a download.
- A backup does not hold the programs. Its own process uses the ones that the memory runs with, because during an update it is the new release already.

## The free memory (RAM) before a start

A start needs much more RAM than the memory uses later. On a server with 2 GB and no swap it takes all of it, and then the home answers nobody. So `brain/ram.ts` looks at the free RAM before each start: when a person turns the memory on, after a restart and after an update. The numbers are in `brain/configuration.ts`.

- "Free" is what the system can give at once: `MemAvailable` on Linux and `kern.memorystatus_level` on a Mac. The usual number for a Mac leaves out all that macOS can take back.
- If a container or a service around the home has a memory limit (cgroup v2), the smaller number counts. Files that Linux only keeps for speed count as free there too.
- In the first minute of the server the home still loads. If there is not at least 1 GB more than the memory needs, the server waits for that minute and looks again. The page says "Starting".
- With too little, nothing starts. The page names the free and the needed RAM. `server/memory/problem_words.ts` writes the sentences for this and for each other reason, and the web and the iPhone app show them. If the memory was on, it stays chosen, and the server tries again each minute. The notes stay.
- This is a look and not a limit. A program that takes the RAM after the look can still fill the computer.
- If one program of GBrain ends by itself and starts again, nothing looks at the RAM before that start.

## The iPhone app

It has the same setup, page and rows as the web, in `ios/RegularStaff/Features/More/Memory`. `StaffMemory` is its one entry point: each screen reads the memory there, and changes it with `change`.

- The app shows the feature only if `/api/meta` says that it is shown. A home without this field hides it too.
- The app reads the words for a reason why learning stopped from the home (`title`, `text` and `setup_text`), so it can also show a reason that it does not know. With a home that does not send them, the app says only "Learning has stopped.". Only the reasons that the app knows have the button "Try again".
- The app does not show or change the account of a model. It lists the models of the default account. If it changes a model of the same agent, the home keeps the account.
- The app opens nothing on a Mac by itself. Its button asks the home, and the window opens on the Mac.
- The first text on how to work with the User is also answered on the web only, and Review on the iPhone does not name it.
- Claims are answered on the web. If only claims wait, Review on the iPhone says so, and its count leaves them out. The Live Activity still says "All clear.".

## Code

`server/memory/` is one module with five submodules. Nothing goes around these entry points.

| Part                               | Its one job                                                                              | Entry points                                                                                                                                                             |
| ---------------------------------- | ---------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `service.ts`, the front            | What the owner chose, who can use the memory, when the night runs, what the page says    | `view`, `change`, `try_again`, `agents_in_use`, `agents_changed`, `commands`, `use`, `use_for_learning`, `run_agent`, `reading`, `bring`, `claims`, `judge`, `tokens`, `start`, `close` |
| `search/search.ts`                 | Holds the key of the search service, and lets only a search go out with it               | `check`, `start`, `stop`, `refused`                                                                                                                                      |
| `brain/brain.ts`                   | Keeps GBrain and its database running with given settings. All words of GBrain are here. | `run`, `stop`, `commands`, `use`, `use_for_learning`, `read`, `read_mac`, `bring`, `night`, `claims`, `judge`, `try_again`, `tokens`                                     |
| `agents/agents.ts`                 | Knows which agent gives each model, and answers GBrain                                   | `options`, `models`, `check`, `did_not_answer`, `in_use`, `without_removed_accounts`, `run`, `start`, `stop`                                                                                                   |
| `learning/learning.ts`             | Turns finished work into pages, lessons and guidance                                     | `start`, `close`, `try_again`, `agents_changed`, `view`                                                                                                                                    |
| `mac/door.ts` | The address on this machine where GBrain asks for messages and contacts, open only while it reads | `open`, `close` |
| `backup.ts`                        | The one door for a backup, a restore and a move of the home                              | `memory_backup(database_path)`: `folder`, `refresh`, `read`, `restored`                                                                                                  |

`memory.ts` holds the front and the learning together. The versions, the locks and the text that waits belong to the Worker types (`server/worker_types/versions.ts`), so the guidance works with the memory off. The text for The Boss and the Managers is the one row of the table `working_text`: `working_text/store.ts` keeps and gives it, and `working_text/writer.ts` writes it. It is not in the folder of the memory, because a backup takes only the copy from there. `web/src/components/memory/WorkingText.svelte` is its row and sheet in Settings.

`claims.ts` holds the claims that wait and the answers on their way, for the front. `brain/copy.ts` makes each copy. From outside `brain/`, only `backup.ts` uses it. `server/conversation/runtime/memories.ts` is the one place in a conversation that asks for pages, for a prompt and for a steer. `private_requests.ts` answers for each private address of the memory on this machine. `composition.ts` puts the parts together, `routes.ts` is the HTTP door, and `release_programs.ts` puts the programs in a package. `web/src/components/settings/MemorySettings.svelte` is the page, and `web/src/components/memory/MemorySetup.svelte` is the setup.

`server/memory_sources/` holds the accounts, the Slack channels and the public links. It has six ways in: `view`, `channels`, `change`, `agents_changed`, `start` and `close`. It gives its pages and accounts to the memory only through `reading()` of the front. `web/src/components/memory/MemorySources.svelte` is its list, for the setup and the page. `MacSources.svelte` puts the two rows of the Mac there. Both pages take the state of the Mac from the iMessage account.

## Voice notes

In memory settings, record a note, choose an audio file or paste an existing transcript. Only audio needs the speech service configured for messages. If transcription fails, the same tab keeps the recording for Retry. Check or correct the words before sending. The recording checkbox starts on for each new note. Clear it to save only the words. After checking the saved page, Regular Staff attaches the audio with GBrain’s raw upload. It then puts a link to the recording below the words, because an original opens only while its page links it. If the first or edited transcript contains a recognized secret, only the cleaned text is saved.

The User sends a note here, and The Boss with `staff memory voice`. Only these two can. The memory agent uses the packaged GBrain voice-note-ingest skill and its hardening guide. The same message ID follows a retry. Sending is the approval for pages that staff can read, so the skill asks no second question. Regular Staff removes recognized secrets and checks the quoted words and message ID on the saved page before it reports success.

## Old chats

Choose a ChatGPT or Claude ZIP or JSON export in memory settings. The browser lists the conversations locally and sends only the selected rows. The Boss does the same with `staff memory chats FILE`, for the `conversations.json` of an unpacked export. Only the User and The Boss can preview or import. A change to the selection requires another preview.

An export can hold hundreds of megabytes, so the browser sends it in parts: the first chat alone, then up to 20 chats or 4 million letters at a time. For each part, Regular Staff cleans recognized secrets, also inside the JSON of a canvas document, writes a private temporary file, runs GBrain’s `transcripts ingest` in the default source and removes the file. The preview is a dry run of GBrain. After an import, Regular Staff reads the first page of the part back. The page shows how many chats are done.

A chat that GBrain cannot read is named, and the others go on. If one chat ends the whole run, Regular Staff halves the part until it finds that chat. If the window closes, the finished parts stay. Choose the same export again, and GBrain skips what it has. Keep the export because a search copy can omit tool details. The import needs no account connection and never starts a sync or changes session archiving.

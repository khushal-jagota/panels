# Native iOS compatibility

The iPhone app and the home can update at different times. The home declares the earliest app build it accepts, and the app declares the earliest home compatibility level it can use.

Every native request identifies its build, and one server boundary checks it before a read, action or stream. An unsupported app asks for an update from TestFlight and keeps unsent drafts. If the home is too old, the app covers its screens, keeps drafts and queued work, and offers the home's Update action when a release is available. The home reports its level in `/api/meta`. Level 1 is the original contract. Level 2 adds one upload address for photos, videos and files. Level 3 returns from a sign-in to the address that the app names, `regularstaff://` or `panels://`. The app needs level 2.

A check before publication requires a fresh compatibility review when backend code changes. A signed-device check is a separate release step. The [release procedure](../ops/ios/compatibility.md) explains the checks and the review record.

Above build 21, the review must show an unexpired TestFlight build at or above the minimum. An internal build qualifies if a reading from Mac 1 lists at least one outside group and every outside group has zero testers. An open public link alone does not block publication. The release checks the 12-hour limit when it creates the receipt and again after uploads.

A home can be new enough for the app and too old for one action. Then only that action is off, and its screen says "Update Regular Staff on your home first" before the press. Each action names what it needs in `HomeNeed`: a home level, or something that each newer home sends. Approve needs a review plan on the Ticket. The app reads the home's level again on each connection.

The home sends the iPhone app an ordinary link in place of the image line of each live page in a proposal, because older builds show a dead name for such a line (`server/ios_compatibility/shown_pages.ts`). The end of the address says that the link was a page. A newer build reads this mark, and also the image line itself, and shows the page. When a person edits such a result in the app, the home turns back exactly these links. The read of one Ticket also lists the address and the size in bytes of each page, so that the app loads the small ones first. The home sends no card for one text, so the app shows the text itself. A card with a kind of part that a build does not know, such as `anything` beside other parts, shows as its plain text.

The app shows nothing for a page block that it does not know. So the home sends it a text block with a link in place of each `html` block, with the same mark at the end of the address (`server/ios_compatibility/page_html_blocks.ts`). The app sends the whole page back for one tick in a checklist, and the home then turns each link back into its block by the block ID. A newer build shows the page live when such a link stands alone in its text block.

The app shows the code of live HTML in a chat message. So the home sends it a link to the kept copy of each page, alone in its paragraph, in the place of the page (`server/ios_compatibility/message_pages.ts`). A newer build runs the page in that place, and an older build opens the link as a page. HTML in the text of a message from before kept copies gets a link too. An HTML file in such a message stays as written. A build that says `closed_pages` in its client identity closes the page of an agent that asks first itself. An older build gets one sentence in its place (`server/files/closed_page/old_app.ts`). A reply that still arrives comes as written, and a newer build shows a placeholder from its first HTML until it ends.

The app cannot read the receipt of a decision that names an agent as the next Reviewer. The home names the User there instead (`server/ios_compatibility/agent_reviewers.ts`). The app does not use that name.

The code is in `server/ios_compatibility/`, `ios/MessageSending/` and `ios/RegularStaff/Core/Networking/`. The review record is `server/ios_compatibility/review.json`.

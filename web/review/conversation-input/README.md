This review artifact compiles the current conversation components into one HTML file, with synthetic conversations. It opens in Regular Staff's opaque-origin, `allow-scripts` artifact sandbox. It sends no messages to agents.

Build from the repository root after `npm ci --prefix web`:

```sh
node web/review/conversation-input/build.mjs "${REGULAR_STAFF_TICKET_ARTIFACTS_DIR:?}/preview.html"
```

Without an output argument, the builder writes `web/review-dist/conversation-input.html`. A sibling `.build.json` records the source commit and hashes. Rebuild after the final commit to tie the artifact to that revision.

The preview does not show worker isolation, live artifact navigation, files, slash commands, provider changes or live endpoints. To see exact 1250-pixel layout, open the artifact in a frame at least that wide. The opaque sandbox rejects session storage, so drafts do not survive a reload or a switch between Ticket and Manager.

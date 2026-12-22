# Claude recordings

`background-handback.recorded.json` holds real inbound stream-json frames from Claude Code 2.1.322 through Agent SDK 0.3.316, captured on November 24, 2026, with the installed Claude login and Haiku. The Regular Staff prompt UUID and private filesystem paths are replaced.

The prompt asked for one background Agent that runs `sleep 20`, an immediate `SPAWNED` reply, and `echo NOTICE_RECEIVED` after the hand-back.

In this version, a nested Bash task notification arrives before the root Agent notification. The root result of the hand-back has `origin.kind: peer`, not `task-notification`.

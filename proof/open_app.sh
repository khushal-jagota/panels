#!/bin/bash
EV="$RUNNER_TEMP/mac"; open -g -a '/Applications/Regular Staff.app' --args --remote-debugging-port=9333; sleep 15; screencapture -x "$EV/app-$1-start.png"
(cd "$GITHUB_WORKSPACE/server" && perl -e 'alarm 90; exec @ARGV' node ../proof/open_app.mjs "$EV" "$1"); screencapture -x "$EV/app-$1-end.png"

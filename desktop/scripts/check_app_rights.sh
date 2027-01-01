#!/bin/bash
# Fail if another account on the same Mac cannot open this app.
# Usage: check_app_rights.sh APP
set -euo pipefail
# Everything is readable, links too. Every folder opens, and every program runs.
closed=$(find "$1" \( ! -perm -044 -o -type d ! -perm -011 -o -type f -perm -100 ! -perm -011 \) -print)
if [ -n "$closed" ]; then
  echo "Only the owner can use $(wc -l <<< "$closed" | tr -d ' ') parts of $1. The first ones:" >&2
  head -5 <<< "$closed" >&2 || true
  exit 1
fi
echo "Every account can open $1"

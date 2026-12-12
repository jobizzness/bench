#!/bin/bash
# A stand-in for the claude CLI. Records argv and env to $FAKE_CLAUDE_OUT, then
# answers each stdin line with testdata/turn.jsonl, "echo: <text>" as the result.
here=$(cd "$(dirname "$0")" && pwd)
if [ -n "$FAKE_CLAUDE_OUT" ]; then
  printf '%s\n' "$@" > "$FAKE_CLAUDE_OUT.args"
  env > "$FAKE_CLAUDE_OUT.env"
  pwd > "$FAKE_CLAUDE_OUT.cwd"
fi
if [ "$FAKE_CLAUDE_MODE" = crash ]; then
  echo boom >&2
  exit 3
fi
while IFS= read -r line; do
  text=$(printf '%s' "$line" | sed 's/.*"content":"\(.*\)"}}$/\1/')
  sed "s|__TEXT__|echo: $text|g" "$here/turn.jsonl"
done

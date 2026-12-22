#!/bin/sh
[ "$1" = "-version" ] && exit 0

exec 2>/dev/null

for output; do :; done

[ "$output" = "-" ] && exit 0

[ -n "$FAKE_FFMPEG_LOG" ] && echo "$*" >> "$FAKE_FFMPEG_LOG"

sleep "${FAKE_FFMPEG_SECONDS:-0}"

case "$*" in
  *kills-worker*) kill -9 "$PPID" ;;
esac

echo image > "${output#file:}"

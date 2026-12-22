#!/bin/sh
[ "$1" = "-version" ] && exit 0

exec 2>/dev/null

for output; do :; done

[ -n "$FAKE_FFMPEG_LOG" ] && echo "$*" >> "$FAKE_FFMPEG_LOG"

sleep "${FAKE_FFMPEG_SECONDS:-0}"
echo image > "${output#file:}"

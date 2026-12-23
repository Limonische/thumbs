#!/bin/sh
[ "$1" = "-version" ] && exit 0

exec 2>/dev/null

case "$*" in
  *metadata=print*) exit 0 ;;
esac

[ -n "$FAKE_FFMPEG_LOG" ] && echo "$*" >> "$FAKE_FFMPEG_LOG"

sleep "${FAKE_FFMPEG_SECONDS:-0}"

case "$*" in
  *kills-worker*) kill -9 "$PPID" ;;
esac

for argument; do
  case "$argument" in
    file:*) [ "$previous" = "-i" ] || echo image > "${argument#file:}" ;;
  esac

  previous=$argument
done

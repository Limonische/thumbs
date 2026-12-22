#!/bin/sh
set -eu

folder="${1:-samples}"

mkdir -p "$folder/trips"

video() {
  ffmpeg -nostdin -loglevel error -y -f lavfi -i "testsrc2=size=$2:rate=25:duration=$3" -pix_fmt yuv420p "$folder/$1"
}

video landscape.mp4 1280x720 5
video portrait.mp4 720x1280 5
video short.mp4 640x360 0.2
video trips/beach.mov 1920x1080 5
video trips/MOUNTAINS.MKV 1280x720 5

ffmpeg -nostdin -loglevel error -y \
  -f lavfi -i "color=black:size=1280x720:rate=25:duration=2" \
  -f lavfi -i "testsrc2=size=1280x720:rate=25:duration=3" \
  -filter_complex "[0][1]concat=n=2:v=1" -pix_fmt yuv420p "$folder/black-intro.mp4"

ffmpeg -nostdin -loglevel error -y -f lavfi -i "sine=duration=2" "$folder/audio-only.mp4"

head -c 50000 /dev/urandom > "$folder/corrupt.mp4"

echo "Created 8 samples in $folder: 6 videos, 1 without a picture and 1 corrupt"

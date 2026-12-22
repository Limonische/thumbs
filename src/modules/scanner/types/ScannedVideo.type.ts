export type VideoFile = {
  path: string
  size: number
  modifiedAt: number
}

export type ScannedVideo = VideoFile & { isSettling: boolean }

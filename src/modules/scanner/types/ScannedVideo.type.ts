import type { VideoFile } from '#src/modules/catalog/types/VideoFile.type'

export type ScannedVideo = VideoFile & { isSettling: boolean }

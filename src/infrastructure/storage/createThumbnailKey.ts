import { IMAGE_EXTENSION } from '#src/infrastructure/storage/imageFormat'

export const createThumbnailKey = (videoPath: string, width: number) => `${videoPath}.${width}.${IMAGE_EXTENSION}`

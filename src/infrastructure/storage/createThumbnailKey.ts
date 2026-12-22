import { IMAGE_EXTENSION } from '#src/infrastructure/storage/imageFormat'

export const createThumbnailKey = (videoPath: string) => `${videoPath}.${IMAGE_EXTENSION}`

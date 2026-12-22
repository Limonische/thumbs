import { IMAGE_EXTENSION } from '#src/modules/storage/imageFormat'

export const createThumbnailKey = (videoPath: string) => `${videoPath}.${IMAGE_EXTENSION}`

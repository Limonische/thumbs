import { IMAGE_EXTENSION } from '#src/modules/storage/ImageFormat.constant'

export const createThumbnailKey = (videoPath: string) => `${videoPath}.${IMAGE_EXTENSION}`

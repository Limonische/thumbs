export default interface ThumbnailProcessInterface {
  kill(): void
  waitForCompletion(): Promise<number>
  getStderr(): string
}

export type ThumbnailImage = {
  width: number
  path: string
}

export type StartThumbnailProcess = (videoPath: string, images: ThumbnailImage[]) => ThumbnailProcessInterface

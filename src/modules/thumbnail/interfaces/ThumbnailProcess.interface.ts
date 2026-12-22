export default interface ThumbnailProcessInterface {
  kill(): void
  waitForCompletion(): Promise<number>
  getStderr(): string
}

export type StartThumbnailProcess = (videoPath: string, outputPath: string) => ThumbnailProcessInterface

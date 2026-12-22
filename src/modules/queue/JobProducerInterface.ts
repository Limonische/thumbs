export type ThumbnailJob = {
  videoId: number
  path: string
  size: number
  modifiedAt: number
}

export default interface JobProducerInterface {
  enqueue(jobs: ThumbnailJob[]): Promise<void>
  countWaiting(): Promise<number>
  close(): Promise<void>
}

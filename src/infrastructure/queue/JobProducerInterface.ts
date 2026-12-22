import type { ThumbnailJob } from '#src/infrastructure/queue/ThumbnailJob'

export default interface JobProducerInterface {
  enqueue(jobs: ThumbnailJob[]): Promise<void>
  countWaiting(): Promise<number>
  close(): Promise<void>
}

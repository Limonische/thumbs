import type JobProducerInterface from '#src/infrastructure/queue/JobProducerInterface'
import type { ThumbnailJob } from '#src/infrastructure/queue/ThumbnailJob'

export default class RecordingProducer implements JobProducerInterface {
  public batches: ThumbnailJob[][] = []
  public waiting = 0

  public get queuedPaths() {
    return this.batches
      .flat()
      .map(({ path }) => path)
      .sort()
  }

  public async enqueue(jobs: ThumbnailJob[]) {
    this.batches.push(jobs)
  }

  public async countWaiting() {
    return this.waiting
  }

  public async close() {
    return
  }
}

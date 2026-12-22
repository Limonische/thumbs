import type JobProducerInterface from '#src/infrastructure/queue/JobProducerInterface'
import type { ThumbnailJob } from '#src/infrastructure/queue/JobProducerInterface'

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
    await Promise.resolve()
    this.batches.push(jobs)
  }

  public async countWaiting() {
    return await Promise.resolve(this.waiting)
  }

  public async close() {
    await Promise.resolve()
  }
}

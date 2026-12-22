import FrozenOperationException from '#src/common/exceptions/FrozenOperation.exception'
import UnavailableException from '#src/common/exceptions/Unavailable.exception'
import type StuckOperationsTracker from '#src/common/services/StuckOperations.tracker'
import type ThumbnailStorageInterface from '#src/modules/storage/interfaces/ThumbnailStorage.interface'

export default class DeadlineStorage implements ThumbnailStorageInterface {
  constructor(
    private readonly storage: ThumbnailStorageInterface,
    private readonly stuck: StuckOperationsTracker,
    private readonly deadlineMs: number,
  ) {}

  public get location() {
    return this.storage.location
  }

  public async store(key: string, filePath: string) {
    await this.run(key, () => this.storage.store(key, filePath))
  }

  public async exists(key: string) {
    return await this.run(key, () => this.storage.exists(key))
  }

  public async delete(key: string) {
    await this.run(key, () => this.storage.delete(key))
  }

  private async run<T>(key: string, operation: () => Promise<T>) {
    try {
      return await this.stuck.runWithin(this.deadlineMs, `The thumbnail ${key}`, operation)
    } catch (error) {
      if (!(error instanceof FrozenOperationException)) throw error

      throw new UnavailableException('The output folder does not respond', { cause: error })
    }
  }
}

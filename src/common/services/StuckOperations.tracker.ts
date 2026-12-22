import UnavailableException from '#src/common/exceptions/Unavailable.exception'

export default class StuckOperationsTracker {
  private readonly operations = new Set<Promise<unknown>>()

  constructor(private readonly limit: number) {}

  public get count() {
    return this.operations.size
  }

  public get isLimitReached() {
    return this.count >= this.limit
  }

  public track(operation: Promise<unknown>) {
    const release = () => {
      this.operations.delete(operation)
    }

    this.operations.add(operation)
    operation.then(release, release)
  }

  public async assertAvailable() {
    await Promise.resolve()

    if (this.isLimitReached) throw new UnavailableException(`${this.count} operations are stuck`)
  }
}

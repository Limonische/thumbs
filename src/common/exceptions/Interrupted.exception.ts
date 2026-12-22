export default class InterruptedException extends Error {
  public override readonly name = 'InterruptedException'

  constructor() {
    super('Interrupted by a shutdown')
  }
}

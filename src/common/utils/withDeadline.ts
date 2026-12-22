import { settlesWithin } from '#src/common/utils/settlesWithin'

export const withDeadline = async <T>(operation: Promise<T>, deadlineMs: number) => {
  if (!(await settlesWithin(operation, deadlineMs))) throw new Error(`No answer within ${deadlineMs / 1_000} seconds`)

  return await operation
}

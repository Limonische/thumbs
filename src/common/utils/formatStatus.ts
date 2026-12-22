import { formatCount } from '#src/common/utils/formatCount'
import type VideoStatus from '#src/modules/catalog/constants/VideoStatus.enum.constant'
import type { VideoFailure } from '#src/modules/catalog/types/VideoFailure.type'

const getWidth = (values: string[]) => Math.max(...values.map(({ length }) => length))

export const formatStatus = ({ done, pending, failed }: Record<`${VideoStatus}`, number>, failures: VideoFailure[]) => {
  const summary = Object.entries({ done, pending, failed })
    .map(([status, count]) => `${count.toLocaleString('en-US')} ${status}`)
    .join('   ')

  const pathWidth = getWidth(failures.map(({ path }) => path))
  const errorWidth = getWidth(failures.map(({ error }) => error))

  const lines = failures.map(
    ({ path, error, attempts }) =>
      `  ${path.padEnd(pathWidth)}  ${error.padEnd(errorWidth)}   ${formatCount(attempts, 'attempt')}`,
  )
  const hiddenCount = failed - failures.length

  return [summary, ...lines, ...(hiddenCount > 0 ? [`  and ${hiddenCount.toLocaleString('en-US')} more`] : [])].join(
    '\n',
  )
}

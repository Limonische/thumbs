import ExitCode from '#src/commands/ExitCode.enum.constant'
import ConfigurationException from '#src/common/exceptions/Configuration.exception'
import InterruptedException from '#src/common/exceptions/Interrupted.exception'
import UnavailableException from '#src/common/exceptions/Unavailable.exception'
import SourceUnreadableException from '#src/modules/file-system/SourceUnreadable.exception'
import OutageTimeoutException from '#src/modules/resilience/OutageTimeout.exception'
import type StuckOperationsTracker from '#src/modules/resilience/StuckOperations.tracker'

const FORCED_EXIT_DELAY_MS = 1_000

const EXPECTED_EXCEPTIONS = [
  ConfigurationException,
  OutageTimeoutException,
  SourceUnreadableException,
  UnavailableException,
]

export type CommandContext = {
  signal: AbortSignal
  watchStuckOperations: (stuck: StuckOperationsTracker) => void
}

export type CommandTask = (context: CommandContext) => Promise<ExitCode>

const createShutdownSignal = () => {
  const controller = new AbortController()

  for (const signal of ['SIGINT', 'SIGTERM'] as const) {
    process.once(signal, () => {
      controller.abort(new InterruptedException())
    })
  }

  return controller.signal
}

const describeError = (error: unknown) => {
  if (!(error instanceof Error)) return String(error)

  if (!EXPECTED_EXCEPTIONS.some(Exception => error instanceof Exception)) return error.stack ?? error.message

  return error.cause instanceof Error ? `${error.message}: ${error.cause.message}` : error.message
}

const runTask = async (task: CommandTask, context: CommandContext) => {
  try {
    return await task(context)
  } catch (error) {
    if (error instanceof InterruptedException) return ExitCode.INTERRUPTED

    process.stderr.write(`${describeError(error)}\n`)

    return ExitCode.UNABLE
  }
}

export const runCommand = async (task: CommandTask) => {
  const trackers: StuckOperationsTracker[] = []

  process.exitCode = await runTask(task, {
    signal: createShutdownSignal(),
    watchStuckOperations: stuck => trackers.push(stuck),
  })

  setTimeout(() => {
    if (trackers.some(({ hasUnfinishedOperations }) => hasUnfinishedOperations)) {
      process.stderr.write('Some operations are still frozen, so the process is ending itself\n')

      // process.exit() waits for frozen file system calls and would never return.
      process.kill(process.pid, 'SIGKILL')
    }

    process.exit()
  }, FORCED_EXIT_DELAY_MS).unref()
}

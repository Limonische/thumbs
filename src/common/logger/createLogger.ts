import { pino, stdSerializers } from 'pino'
import { PinoPretty as createPrettyStream } from 'pino-pretty'

const STDERR = 2

export const createLogger = (level: string) => {
  const options = { level, serializers: { error: stdSerializers.err } }

  if (!process.stderr.isTTY) return pino(options, pino.destination({ dest: STDERR, sync: true }))

  return pino(
    options,
    createPrettyStream({ destination: STDERR, sync: true, ignore: 'pid,hostname', errorLikeObjectKeys: ['error'] }),
  )
}

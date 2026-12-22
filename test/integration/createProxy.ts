import type { AddressInfo, Socket } from 'node:net'
import { connect, createServer } from 'node:net'

export const createProxy = async (host: string, port: number) => {
  const sockets = new Set<Socket>()
  let isInterrupted = false
  let isFrozen = false

  const server = createServer(socket => {
    if (isInterrupted) {
      socket.destroy()

      return
    }

    if (isFrozen) {
      sockets.add(socket.on('error', () => undefined))

      return
    }

    const upstream = connect(port, host)

    for (const [source, target] of [
      [socket, upstream],
      [upstream, socket],
    ] as const) {
      sockets.add(source)
      source.on('error', () => target.destroy())
      source.on('close', () => {
        sockets.delete(source)
        target.destroy()
      })
      source.pipe(target)
    }
  })

  const destroySockets = () => {
    for (const socket of sockets) socket.destroy()
  }

  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))

  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    interrupt: () => {
      isInterrupted = true
      destroySockets()
    },
    restore: () => {
      isInterrupted = false
    },
    freeze: () => {
      isFrozen = true
    },
    close: () => {
      destroySockets()
      server.close()
    },
  }
}

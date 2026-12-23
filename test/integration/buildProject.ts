import { execFileSync } from 'node:child_process'

export default () => {
  execFileSync('pnpm', ['build'], { stdio: ['ignore', 'ignore', 'inherit'] })
}

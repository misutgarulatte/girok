import { spawnSync } from 'node:child_process'
import { databases } from '../server/databases.ts'

const target = process.argv[2] as keyof typeof databases
const id = databases[target]
if (!id) {
  console.error(`Add the ${target} database's ID to server/databases.ts first. The README explains how to create it.`)
  process.exit(1)
}
const { status } = spawnSync('cf', ['d1', 'migrations', 'apply', id, '--dir', 'server/migrations',
  ...target === 'local' ? ['--local'] : []], { stdio: 'inherit' })
process.exit(status ?? 1)

import {existsSync, realpathSync} from 'node:fs'
import {homedir} from 'node:os'
import {join} from 'node:path'
import type {ExtensionAPI} from '@earendil-works/pi-coding-agent'

const TIMEOUT_MS = 20_000

export function findCollector(
  skills = join(homedir(), '.agents', 'skills'),
): string | undefined {
  if (!existsSync(skills)) return undefined
  const path = join(realpathSync(skills), '..', 'collectors', 'collect.py')
  return existsSync(path) ? path : undefined
}

export default function cstackCollectorExtension(
  pi: ExtensionAPI,
  collector = findCollector(),
): void {
  if (!collector) return
  let reminder: Promise<string> = Promise.resolve('')

  async function collect(...flags: string[]): Promise<string> {
    const args = [collector as string, ...flags]
    const {code, stdout, stderr} = await pi.exec('python3', args, {
      timeout: TIMEOUT_MS,
    })
    if (code !== 0) throw new Error(stderr.trim() || `exit code ${code}`)
    return stdout.trim()
  }

  pi.on('session_start', (event, ctx) => {
    if (event.reason === 'reload') return
    const isAttended = ctx.mode === 'tui'
    reminder = collect(...(isAttended ? ['--remind'] : [])).then(
      output => (isAttended ? output : ''),
      error => {
        if (isAttended)
          ctx.ui.notify(`cstack collector failed: ${error.message}`, 'warning')
        return ''
      },
    )
  })

  pi.on('before_agent_start', async event => {
    if (event.messageType !== 'user') return
    const content = await reminder
    reminder = Promise.resolve('')
    if (!content) return
    return {
      message: {customType: 'cstack-collector', content, display: true},
    }
  })
}

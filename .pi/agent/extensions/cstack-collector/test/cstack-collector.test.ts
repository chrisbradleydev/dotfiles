import {expect, test} from 'bun:test'
import type {ExtensionAPI} from '@earendil-works/pi-coding-agent'
import cstackCollectorExtension, {findCollector} from '../index.ts'

type Handler = (event: object, ctx: object) => unknown

function load(result: {code: number; stdout: string; stderr: string}) {
  const handlers = new Map<string, Handler>()
  const calls: string[][] = []
  const warnings: string[] = []
  const pi = {
    on: (name: string, handler: Handler) => handlers.set(name, handler),
    exec: async (command: string, args: string[]) => {
      calls.push([command, ...args])
      return result
    },
  } as unknown as ExtensionAPI
  cstackCollectorExtension(pi, '/collect.py')
  const ui = {notify: (message: string) => warnings.push(message)}
  return {
    calls,
    warnings,
    start: (mode: string, reason = 'startup') =>
      handlers.get('session_start')?.({reason}, {mode, ui}),
    prompt: () =>
      handlers.get('before_agent_start')?.({messageType: 'user'}, {}),
  }
}

test('hands the reminder to the agent once', async () => {
  const session = load({code: 0, stdout: 'harvest is due\n', stderr: ''})
  session.start('tui')
  expect(session.calls).toEqual([['python3', '/collect.py', '--remind']])
  expect(await session.prompt()).toMatchObject({
    message: {content: 'harvest is due'},
  })
  expect(await session.prompt()).toBeUndefined()
})

test('collects without a reminder in print mode', async () => {
  const session = load({code: 0, stdout: '3 new turns', stderr: ''})
  session.start('print')
  expect(session.calls).toEqual([['python3', '/collect.py']])
  expect(await session.prompt()).toBeUndefined()
})

test('a failing collector warns and never blocks the prompt', async () => {
  const session = load({code: 1, stdout: '', stderr: 'boom'})
  session.start('tui')
  expect(await session.prompt()).toBeUndefined()
  expect(session.warnings).toEqual(['cstack collector failed: boom'])
})

test('does nothing on a machine without cstack', () => {
  expect(findCollector('/nonexistent')).toBeUndefined()
})

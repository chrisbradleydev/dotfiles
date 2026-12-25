import {afterEach, beforeEach, expect, test} from 'bun:test'
import {mkdtempSync, rmSync, writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import skillsetsExtension from '../index.ts'
import {SkillsetManager} from '../src/manager.ts'
import {emptyState, SessionSkillsets} from '../src/session.ts'
import {SkillsetStore} from '../src/store.ts'

let agentDir: string
let store: SkillsetStore
const previousAgentDir = process.env.PI_CODING_AGENT_DIR

beforeEach(() => {
  agentDir = mkdtempSync(join(tmpdir(), 'skillsets-extension-'))
  process.env.PI_CODING_AGENT_DIR = agentDir
  store = new SkillsetStore(join(agentDir, 'skillsets'))
  store.seed()
})

afterEach(() => {
  if (previousAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR
  else process.env.PI_CODING_AGENT_DIR = previousAgentDir
  rmSync(agentDir, {recursive: true, force: true})
})

test('--skillset still applies when config.json is invalid', () => {
  writeFileSync(join(store.root, 'config.json'), '{ bad')
  const handlers: Record<string, (event: unknown, ctx: unknown) => void> = {}
  let footer: string | undefined
  skillsetsExtension({
    on: (name: string, handler: (event: unknown, ctx: unknown) => void) => {
      handlers[name] = handler
    },
    getFlag: () => 'nakedsnake',
    getCommands: () => [],
    appendEntry: () => {},
    registerFlag: () => {},
    registerShortcut: () => {},
    registerCommand: () => {},
  } as never)

  handlers.session_start?.(
    {reason: 'startup'},
    {
      hasUI: true,
      isIdle: () => true,
      sessionManager: {getBranch: () => [], getSessionFile: () => 'a.jsonl'},
      ui: {
        notify: () => {},
        setStatus: (_: string, text?: string) => {
          footer = text
        },
        theme: {fg: (_: string, text: string) => text},
        addAutocompleteProvider: () => {},
      },
    },
  )

  expect(footer).toStartWith('nakedsnake')
})

test('the open manager asks before overwriting a newer save', () => {
  const open = () => {
    const session = new SessionSkillsets(store, () => {})
    session.restore(emptyState('beefcake'))
    return session
  }
  const a = open()
  const b = open()
  b.setSkills('beefcake', () => ['*', '!why'])
  const manager = new SkillsetManager({
    store: b,
    skills: [],
    tui: {requestRender: () => {}},
    theme: {fg: (_: string, text: string) => text},
    keybindings: {
      matches: (data: string, id: string) =>
        data === '\x13' && id === 'app.models.save',
      getKeys: () => [],
    },
  } as never)

  a.setSkills('beefcake', () => ['*', '!land'])
  a.save('beefcake')
  manager.handleInput('\x13')

  expect(store.get('beefcake')?.skills).toEqual(['*', '!land'])
})

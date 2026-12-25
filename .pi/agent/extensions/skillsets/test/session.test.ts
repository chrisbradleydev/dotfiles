import {afterEach, beforeEach, describe, expect, test} from 'bun:test'
import {mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {
  emptyState,
  parseState,
  SessionSkillsets,
  type SessionState,
} from '../src/session.ts'
import {SkillsetStore} from '../src/store.ts'

let home: string
let store: SkillsetStore

function openSession(state: SessionState = emptyState('beefcake')) {
  const entries: SessionState[] = []
  const session = new SessionSkillsets(store, entry => entries.push(entry))
  session.restore(state)
  return {session, entries}
}

function savedFile(name: string): string {
  return readFileSync(join(store.root, name, 'skillset.json'), 'utf8')
}

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'skillsets-session-'))
  store = new SkillsetStore(join(home, 'skillsets'))
  store.seed()
})

afterEach(() => rmSync(home, {recursive: true, force: true}))

describe('two sessions open at once', () => {
  test('switching in one leaves the other alone', () => {
    const a = openSession().session
    const b = openSession().session
    a.use('nakedsnake')
    expect(a.active).toBe('nakedsnake')
    expect(b.active).toBe('beefcake')
  })

  test('toggling skills in one changes neither the other nor the files', () => {
    const a = openSession().session
    const b = openSession().session
    const before = savedFile('beefcake')
    a.setSkills('beefcake', () => ['why'])
    b.setSkills('beefcake', () => ['land'])
    expect(a.get('beefcake')?.skills).toEqual(['why'])
    expect(b.get('beefcake')?.skills).toEqual(['land'])
    expect(savedFile('beefcake')).toBe(before)
  })

  test('varying a skill in one does not reach the other', () => {
    const a = openSession().session
    const b = openSession().session
    a.writeVariation('beefcake', 'why', {text: 'new', base: 'old'})
    expect(a.get('beefcake')?.variations).toEqual(['why'])
    expect(b.get('beefcake')?.variations).toEqual([])
    expect(store.get('beefcake')?.variations).toEqual([])
  })

  test('saving reaches new sessions, and an open one keeps its version', () => {
    const a = openSession().session
    const b = openSession().session
    a.setSkills('beefcake', () => ['why'])
    a.writeVariation('beefcake', 'why', {text: 'new', base: 'old'})
    a.save('beefcake')
    expect(a.get('beefcake')?.status).toBe('saved')
    expect(b.get('beefcake')?.skills).toEqual(['*'])
    expect(b.get('beefcake')?.status).toBe('outdated')
    expect(openSession().session.get('beefcake')).toMatchObject({
      skills: ['why'],
      variations: ['why'],
    })
    b.revert('beefcake')
    expect(b.get('beefcake')).toMatchObject({skills: ['why'], status: 'saved'})
  })

  test('deleting or renaming in one does not take it from the other', () => {
    const a = openSession().session
    const b = openSession().session
    a.rename('beefcake', 'loudbeaver')
    expect(a.active).toBe('loudbeaver')
    a.delete('loudbeaver')
    expect(a.active).toBeUndefined()
    expect(b.active).toBe('beefcake')
    expect(b.get('beefcake')).toMatchObject({skills: ['*'], status: 'unsaved'})
  })

  test('making an outdated skillset the default keeps the newer save', () => {
    const a = openSession().session
    const b = openSession().session
    a.setSkills('beefcake', () => ['why'])
    a.save('beefcake')
    b.saveAsDefault('beefcake')
    expect(store.get('beefcake')?.skills).toEqual(['why'])
  })
})

describe('saving over another session', () => {
  test('is a conflict when both edited, until one version is chosen', () => {
    const a = openSession().session
    const b = openSession().session
    b.setSkills('beefcake', () => ['*', '!why'])
    expect(b.get('beefcake')?.status).toBe('edited')
    a.setSkills('beefcake', () => ['*', '!land'])
    a.save('beefcake')
    expect(b.get('beefcake')?.status).toBe('conflict')
    b.save('beefcake')
    expect(b.get('beefcake')?.status).toBe('saved')
    expect(a.get('beefcake')?.status).toBe('outdated')
  })

  test('a broken saved file does not block edits, and is not overwritten', () => {
    const {session} = openSession()
    const path = join(store.root, 'beefcake', 'skillset.json')
    writeFileSync(path, '<<<<<<< HEAD')
    session.setSkills('beefcake', () => ['why'])
    expect(session.get('beefcake')).toMatchObject({skills: ['why']})
    expect(() => session.save('beefcake')).toThrow()
    expect(readFileSync(path, 'utf8')).toBe('<<<<<<< HEAD')
  })
})

describe('persistence', () => {
  test('a resumed session gets back exactly what it had', () => {
    const {session, entries} = openSession()
    session.setSkills('beefcake', () => ['why'])
    session.create('mine', 'beefcake')
    session.use('mine')
    store.setSkills('beefcake', () => [])
    const resumed = openSession(
      parseState(JSON.parse(JSON.stringify(entries.at(-1)))),
    ).session
    expect(resumed.active).toBe('mine')
    expect(resumed.get('mine')).toMatchObject({
      skills: ['why'],
      status: 'unsaved',
    })
    expect(resumed.get('beefcake')?.skills).toEqual(['why'])
  })

  test('reads the entries that version 1 wrote', () => {
    const {session} = openSession(parseState({name: 'nakedsnake'}))
    expect(session.active).toBe('nakedsnake')
    expect(session.get('nakedsnake')?.skills).toEqual([])
  })

  test('ignores a damaged entry instead of failing', () => {
    expect(parseState('nonsense')).toEqual(emptyState())
    expect(
      parseState({name: 'x', copies: {x: {skills: 'why'}}}).copies,
    ).toEqual({})
  })

  test('undoing an edit by hand clears the edited mark', () => {
    const {session} = openSession()
    session.setSkills('beefcake', () => [])
    expect(session.get('beefcake')?.status).toBe('edited')
    session.setSkills('beefcake', () => ['*'])
    expect(session.get('beefcake')?.status).toBe('saved')
  })

  test('a failed change leaves the session as it was', () => {
    const {session, entries} = openSession()
    writeFileSync(join(store.root, 'nakedsnake', 'skillset.json'), '{ half')
    expect(() => session.use('nakedsnake')).toThrow()
    expect(() => session.use('missing')).toThrow()
    expect(session.active).toBe('beefcake')
    expect(entries).toEqual([])
  })
})

import {afterEach, beforeEach, describe, expect, test} from 'bun:test'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import type {Skill} from '@earendil-works/pi-coding-agent'
import {loadVariation, resolveSkills} from '../src/resolve.ts'
import {SkillsetStore} from '../src/store.ts'

const ORIGINAL =
  '---\nname: why\ndescription: Original words\n---\n\n# Why\n\nstep one\n\nstep two\n\nstep three\n'

let home: string
let store: SkillsetStore
let skill: Skill

function failOnError(name: string, error: unknown): never {
  throw new Error(`${name}: ${error}`)
}

function resolveWhy(skillset: string): Skill | undefined {
  const loaded = store.get(skillset)
  if (!loaded) throw new Error('missing skillset')
  return resolveSkills(store, loaded, [skill], failOnError)[0]
}

beforeEach(() => {
  home = realpathSync(mkdtempSync(join(tmpdir(), 'skillsets-')))
  store = new SkillsetStore(join(home, 'skillsets'))
  const baseDir = join(home, 'skills', 'why')
  mkdirSync(join(baseDir, 'scripts'), {recursive: true})
  writeFileSync(join(baseDir, 'scripts', 'run.sh'), 'echo hi\n')
  writeFileSync(join(baseDir, 'SKILL.md'), ORIGINAL)
  skill = {
    name: 'why',
    description: 'Original words',
    filePath: join(baseDir, 'SKILL.md'),
    baseDir,
    disableModelInvocation: false,
    sourceInfo: {
      path: baseDir,
      source: 'local',
      scope: 'user',
      origin: 'top-level',
    },
  }
})

afterEach(() => rmSync(home, {recursive: true, force: true}))

describe('skillsets on disk', () => {
  test('seeds nakedsnake and beefcake once, and a deleted one stays deleted', () => {
    expect(store.seed()).toBe(true)
    expect(store.list().map(({name, skills}) => [name, skills])).toEqual([
      ['beefcake', ['*']],
      ['nakedsnake', []],
    ])
    store.delete('beefcake')
    expect(store.config().default).toBeUndefined()
    expect(store.seed()).toBe(false)
    expect(store.list().map(skillset => skillset.name)).toEqual(['nakedsnake'])
  })

  test('renaming moves variations and the default', () => {
    store.seed()
    store.writeVariation('beefcake', 'why', {text: 'new', base: 'old'})
    store.rename('beefcake', 'loudbeaver')
    expect(store.config().default).toBe('loudbeaver')
    expect(store.readVariation('loudbeaver', 'why')).toEqual({
      text: 'new',
      base: 'old',
    })
    expect(store.get('beefcake')).toBeUndefined()
  })

  test('copying includes variations, and the copies are independent', () => {
    store.create('one')
    store.writeVariation('one', 'why', {text: 'new', base: 'old'})
    store.create('two', 'one')
    store.deleteVariation('two', 'why')
    expect(store.get('one')?.variations).toEqual(['why'])
    expect(store.get('two')?.variations).toEqual([])
  })

  test('rejects bad names and names that leave the folder', () => {
    store.create('one')
    for (const name of [
      '',
      'one',
      '../one',
      'a b',
      '-a',
      'a--b',
      '.generated',
      'x'.repeat(49),
    ]) {
      expect(() => store.create(name)).toThrow()
    }
    expect(store.get('../skillsets/one')).toBeUndefined()
    expect(() =>
      store.writeVariation('one', '../../x', {text: '', base: ''}),
    ).toThrow()
  })

  test("keeps fields it doesn't know and never overwrites a broken file", () => {
    store.create('one')
    const path = join(store.root, 'one', 'skillset.json')
    writeFileSync(path, '{"version":1,"skills":[],"team":"infra"}')
    store.setSkills('one', () => ['why'])
    expect(JSON.parse(readFileSync(path, 'utf8'))).toEqual({
      version: 1,
      skills: ['why'],
      team: 'infra',
    })

    writeFileSync(path, '{ half')
    expect(store.get('one')?.error).toContain('skillset.json')
    expect(() => store.setSkills('one', () => [])).toThrow()
    expect(readFileSync(path, 'utf8')).toBe('{ half')
  })
})

describe('variations', () => {
  const varied = ORIGINAL.replace('Original words', 'Sharper words').replace(
    'step two',
    'step 2',
  )

  test('the model gets the varied text, description, and supporting files', () => {
    store.create('one')
    store.setSkills('one', () => ['why'])
    store.writeVariation('one', 'why', {text: varied, base: ORIGINAL})
    const resolved = resolveWhy('one')
    expect(resolved?.description).toBe('Sharper words')
    expect(readFileSync(resolved?.filePath ?? '', 'utf8')).toBe(varied)
    expect(
      readFileSync(join(resolved?.baseDir ?? '', 'scripts', 'run.sh'), 'utf8'),
    ).toBe('echo hi\n')
    expect(readFileSync(skill.filePath, 'utf8')).toBe(ORIGINAL)
    expect(
      readFileSync(join(store.root, '.generated', '.gitignore'), 'utf8'),
    ).toBe('*\n')
  })

  test('later changes to the original flow into the variation', () => {
    store.create('one')
    store.setSkills('one', () => ['why'])
    store.writeVariation('one', 'why', {text: varied, base: ORIGINAL})
    resolveWhy('one')
    writeFileSync(skill.filePath, `${ORIGINAL}\nstep four\n`)
    expect(loadVariation(store, 'one', skill).status).toBe('merged')
    const text = readFileSync(resolveWhy('one')?.filePath ?? '', 'utf8')
    expect(text).toContain('step 2')
    expect(text).toContain('step four')
  })

  test('on a conflict the model keeps the saved variation, without markers', () => {
    store.create('one')
    store.setSkills('one', () => ['why'])
    store.writeVariation('one', 'why', {text: varied, base: ORIGINAL})
    writeFileSync(skill.filePath, ORIGINAL.replace('step two', 'step deux'))
    const variation = loadVariation(store, 'one', skill)
    expect(variation.status).toBe('conflict')
    expect(variation.draft).toContain('<<<<<<< variation')
    expect(readFileSync(resolveWhy('one')?.filePath ?? '', 'utf8')).toBe(varied)
  })

  test('a failing variation falls back to the original skill and reports it', () => {
    store.create('one')
    store.setSkills('one', () => ['why'])
    store.writeVariation('one', 'why', {text: varied, base: ORIGINAL})
    const loaded = store.get('one')
    rmSync(join(store.root, 'one', 'variations', 'why', 'SKILL.md'))
    const errors: string[] = []
    const [resolved] = resolveSkills(store, loaded!, [skill], name =>
      errors.push(name),
    )
    expect(resolved).toBe(skill)
    expect(errors).toEqual(['why'])
    expect(existsSync(skill.filePath)).toBe(true)
  })
})

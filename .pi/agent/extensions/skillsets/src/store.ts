import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from 'node:fs'
import {createHash} from 'node:crypto'
import {dirname, join} from 'node:path'

export const FORMAT_VERSION = 1
export const GENERATED_DIR = '.generated'
const NAME = /^[a-z0-9]+(-[a-z0-9]+)*$/
const MAX_NAME_LENGTH = 48
const GENERATED_LIFETIME_MS = 30 * 24 * 60 * 60 * 1000

export interface Skillset {
  name: string
  description?: string
  skills: string[]
  variations: string[]
  error?: string
}

export interface SkillsetConfig {
  default?: string
  shortcut?: string | string[]
}

export interface Variation {
  text: string
  base: string
}

export interface SkillsetContent {
  description?: string
  skills: string[]
  variations: Record<string, Variation>
}

type JsonObject = Record<string, unknown>

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function readJsonObject(path: string): JsonObject {
  const value: unknown = JSON.parse(readFileSync(path, 'utf8'))
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new Error('expected a JSON object')
  }
  return value as JsonObject
}

export function writeFileAtomic(
  path: string,
  content: string,
  mode?: number,
): void {
  mkdirSync(dirname(path), {recursive: true})
  const target = existsSync(path) ? realpathSync(path) : path
  const temporary = `${target}.${process.pid}.tmp`
  writeFileSync(temporary, content)
  if (mode !== undefined) chmodSync(temporary, mode)
  renameSync(temporary, target)
}

function writeJson(path: string, value: JsonObject): void {
  writeFileAtomic(path, `${JSON.stringify(value, null, 2)}\n`)
}

export function normalizeName(input: string): string {
  return input
    .trim()
    .toLowerCase()
    .replace(/[\s_]+/g, '-')
}

export function isSafeName(name: string): boolean {
  return NAME.test(name) && name.length <= 64
}

export class SkillsetStore {
  constructor(readonly root: string) {}

  seed(): boolean {
    if (existsSync(this.root)) return false
    this.write('nakedsnake', {
      description: 'Every skill off, for testing a bare model',
      skills: [],
    })
    this.write('beefcake', {
      description: 'Every skill on, including ones you add later',
      skills: ['*'],
    })
    this.updateConfig({default: 'beefcake'})
    return true
  }

  config(): SkillsetConfig {
    const path = this.configPath()
    if (!existsSync(path)) return {}
    try {
      return readJsonObject(path) as SkillsetConfig
    } catch (error) {
      throw new Error(`Can't read ${path}: ${errorMessage(error)}`)
    }
  }

  setDefault(name: string | undefined): void {
    this.updateConfig({default: name})
  }

  list(): Skillset[] {
    if (!existsSync(this.root)) return []
    return readdirSync(this.root)
      .filter(name => isSafeName(name) && existsSync(this.manifestPath(name)))
      .sort()
      .map(name => this.load(name))
  }

  get(name: string): Skillset | undefined {
    if (!isSafeName(name) || !existsSync(this.manifestPath(name)))
      return undefined
    return this.load(name)
  }

  has(name: string): boolean {
    return isSafeName(name) && existsSync(this.manifestPath(name))
  }

  read(name: string): SkillsetContent {
    const skillset = this.get(name)
    if (!skillset) throw new Error(`No skillset named ${name}`)
    if (skillset.error) throw new Error(`${name}: ${skillset.error}`)
    const {description, skills} = skillset
    return {
      skills,
      variations: Object.fromEntries(
        skillset.variations.map(skill => [
          skill,
          this.readVariation(name, skill),
        ]),
      ),
      ...(description && {description}),
    }
  }

  replace(
    name: string,
    {skills, variations, description}: SkillsetContent,
  ): void {
    this.write(name, {skills, ...(description && {description})})
    for (const [skill, variation] of Object.entries(variations)) {
      this.writeVariation(name, skill, variation)
    }
    for (const skill of this.listVariations(name)) {
      if (!Object.hasOwn(variations, skill)) this.deleteVariation(name, skill)
    }
  }

  create(name: string, copyFrom?: string): void {
    this.assertAvailable(name)
    if (copyFrom === undefined) {
      this.write(name, {skills: []})
      return
    }
    cpSync(this.directory(copyFrom), this.directory(name), {recursive: true})
  }

  rename(from: string, to: string): void {
    if (from === to) return
    this.assertAvailable(to)
    renameSync(this.directory(from), this.directory(to))
    if (this.config().default === from) this.setDefault(to)
  }

  delete(name: string): void {
    rmSync(this.directory(name), {recursive: true})
    if (this.config().default === name) this.setDefault(undefined)
  }

  setSkills(name: string, change: (patterns: string[]) => string[]): void {
    const current = this.load(name)
    if (current.error) throw new Error(`${name}: ${current.error}`)
    this.write(name, {skills: change(current.skills)})
  }

  readVariation(skillset: string, skill: string): Variation {
    const directory = this.variationDirectory(skillset, skill)
    const text = readFileSync(join(directory, 'SKILL.md'), 'utf8')
    const basePath = join(directory, 'BASE.md')
    return {
      text,
      base: existsSync(basePath) ? readFileSync(basePath, 'utf8') : text,
    }
  }

  writeVariation(skillset: string, skill: string, variation: Variation): void {
    const directory = this.variationDirectory(skillset, skill)
    writeFileAtomic(join(directory, 'BASE.md'), variation.base)
    writeFileAtomic(join(directory, 'SKILL.md'), variation.text)
  }

  deleteVariation(skillset: string, skill: string): void {
    rmSync(this.variationDirectory(skillset, skill), {
      recursive: true,
      force: true,
    })
  }

  prepareGenerated(skill: string, key: string): string {
    const root = join(this.root, GENERATED_DIR)
    const ignore = join(root, '.gitignore')
    if (!existsSync(ignore)) writeFileAtomic(ignore, '*\n')
    const hash = createHash('sha256').update(key).digest('hex').slice(0, 12)
    const directory = join(root, `${skill}-${hash}`)
    mkdirSync(directory, {recursive: true})
    const now = new Date()
    utimesSync(directory, now, now)
    return directory
  }

  pruneGenerated(now = Date.now()): void {
    const root = join(this.root, GENERATED_DIR)
    if (!existsSync(root)) return
    for (const entry of readdirSync(root)) {
      const path = join(root, entry)
      const stats = statSync(path, {throwIfNoEntry: false})
      if (!stats?.isDirectory()) continue
      if (now - stats.mtimeMs > GENERATED_LIFETIME_MS)
        rmSync(path, {recursive: true, force: true})
    }
  }

  nameError(name: string): string | undefined {
    if (!name) return 'Type a name'
    if (!NAME.test(name)) return 'Use letters, numbers, and single hyphens'
    if (name.length > MAX_NAME_LENGTH)
      return `Use at most ${MAX_NAME_LENGTH} characters`
    if (existsSync(this.directory(name))) return `${name} already exists`
    return undefined
  }

  private assertAvailable(name: string): void {
    const error = this.nameError(name)
    if (error) throw new Error(error)
  }

  private load(name: string): Skillset {
    const variations = this.listVariations(name)
    try {
      const manifest = readJsonObject(this.manifestPath(name))
      if (
        typeof manifest.version === 'number' &&
        manifest.version > FORMAT_VERSION
      ) {
        throw new Error(
          `version ${manifest.version} needs a newer pi-skillsets`,
        )
      }
      const skills = manifest.skills
      if (
        !Array.isArray(skills) ||
        !skills.every(skill => typeof skill === 'string')
      ) {
        throw new Error('"skills" must be a list of names')
      }
      const description = manifest.description
      return {
        name,
        skills,
        variations,
        ...(typeof description === 'string' && {description}),
      }
    } catch (error) {
      return {
        name,
        skills: [],
        variations,
        error: `skillset.json: ${errorMessage(error)}`,
      }
    }
  }

  private listVariations(name: string): string[] {
    const directory = join(this.directory(name), 'variations')
    if (!existsSync(directory)) return []
    return readdirSync(directory)
      .filter(
        skill =>
          isSafeName(skill) && existsSync(join(directory, skill, 'SKILL.md')),
      )
      .sort()
  }

  private write(name: string, changes: JsonObject): void {
    const path = this.manifestPath(name)
    const existing = existsSync(path)
      ? readJsonObject(path)
      : {version: FORMAT_VERSION}
    writeJson(path, {...existing, ...changes})
  }

  private updateConfig(changes: SkillsetConfig): void {
    writeJson(this.configPath(), {...this.config(), ...changes})
  }

  private configPath(): string {
    return join(this.root, 'config.json')
  }

  private directory(name: string): string {
    if (!isSafeName(name)) throw new Error(`Invalid skillset name: ${name}`)
    return join(this.root, name)
  }

  private manifestPath(name: string): string {
    return join(this.directory(name), 'skillset.json')
  }

  private variationDirectory(skillset: string, skill: string): string {
    if (!isSafeName(skill))
      throw new Error(`Can't vary a skill named "${skill}"`)
    return join(this.directory(skillset), 'variations', skill)
  }
}

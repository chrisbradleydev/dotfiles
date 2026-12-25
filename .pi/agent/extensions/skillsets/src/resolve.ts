import {
  cpSync,
  existsSync,
  lstatSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  rmSync,
  statSync,
  symlinkSync,
} from 'node:fs'
import {basename, join} from 'node:path'
import {
  parseFrontmatter,
  type Skill,
  stripFrontmatter,
} from '@earendil-works/pi-coding-agent'
import {diffLines, type DiffLine, merge3} from './merge.ts'
import {isEnabled} from './patterns.ts'
import {type Skillset, type Variation, writeFileAtomic} from './store.ts'

export interface VariationSource {
  readVariation(skillset: string, skill: string): Variation
  prepareGenerated(skill: string, key: string): string
}

export type VariationStatus = 'current' | 'merged' | 'conflict'

export interface EffectiveVariation {
  status: VariationStatus
  text: string
  original: string
  draft: string
}

export interface DiffSummary {
  added: number
  removed: number
  changes: DiffLine[]
}

const READ_ONLY = 0o444

export function loadVariation(
  store: VariationSource,
  skillset: string,
  skill: Skill,
): EffectiveVariation {
  const {text, base} = store.readVariation(skillset, skill.name)
  const original = readFileSync(skill.filePath, 'utf8')
  if (original === base) return {status: 'current', text, original, draft: text}
  const merged = merge3(base, text, original)
  return merged.conflicts === 0
    ? {status: 'merged', text: merged.text, original, draft: merged.text}
    : {status: 'conflict', text, original, draft: merged.text}
}

export function summarizeDiff(original: string, text: string): DiffSummary {
  const changes = diffLines(original, text).filter(line => line.type !== 'same')
  const added = changes.filter(line => line.type === 'added').length
  return {added, removed: changes.length - added, changes}
}

export function skillTextError(text: string): string | undefined {
  try {
    const {description} = parseFrontmatter(text).frontmatter
    if (typeof description === 'string' && description.trim()) return undefined
    return 'The frontmatter needs a description'
  } catch (error) {
    return `The frontmatter isn't valid YAML: ${error instanceof Error ? error.message.split('\n')[0] : error}`
  }
}

export function describeSkill(skill: Skill, text: string): Skill {
  if (skillTextError(text)) return skill
  const {frontmatter} = parseFrontmatter(text)
  return {
    ...skill,
    description: String(frontmatter.description),
    disableModelInvocation: frontmatter['disable-model-invocation'] === true,
  }
}

function isVaried(skillset: Skillset, skill: Skill): boolean {
  return skillset.variations.includes(skill.name)
}

export function previewSkills(
  store: VariationSource,
  skillset: Skillset,
  skills: Skill[],
): Skill[] {
  return skills
    .filter(skill => isEnabled(skillset.skills, skill.name))
    .map(skill =>
      isVaried(skillset, skill)
        ? describeSkill(skill, loadVariation(store, skillset.name, skill).text)
        : skill,
    )
}

export function resolveSkills(
  store: VariationSource,
  skillset: Skillset,
  skills: Skill[],
  onError: (skill: string, error: unknown) => void,
): Skill[] {
  return skills
    .filter(skill => isEnabled(skillset.skills, skill.name))
    .map(skill => {
      if (!isVaried(skillset, skill)) return skill
      try {
        return generateSkill(store, skillset.name, skill)
      } catch (error) {
        onError(skill.name, error)
        return skill
      }
    })
}

function generateSkill(
  store: VariationSource,
  skillset: string,
  skill: Skill,
): Skill {
  const {text} = loadVariation(store, skillset, skill)
  const directory = store.prepareGenerated(
    skill.name,
    `${skill.filePath}\0${text}`,
  )
  const filePath = join(directory, 'SKILL.md')
  linkSupportingFiles(skill, directory)
  if (!existsSync(filePath) || readFileSync(filePath, 'utf8') !== text) {
    writeFileAtomic(filePath, text, READ_ONLY)
  }
  return {...describeSkill(skill, text), filePath, baseDir: directory}
}

function linkSupportingFiles(skill: Skill, directory: string): void {
  const wanted = new Set(readdirSync(skill.baseDir))
  wanted.delete('SKILL.md')
  wanted.delete(basename(skill.filePath))
  for (const entry of readdirSync(directory)) {
    if (entry !== 'SKILL.md' && !wanted.has(entry)) {
      rmSync(join(directory, entry), {recursive: true, force: true})
    }
  }
  for (const entry of wanted)
    linkOrCopy(join(skill.baseDir, entry), join(directory, entry))
}

function linkOrCopy(source: string, target: string): void {
  if (isLinkTo(target, source)) return
  rmSync(target, {recursive: true, force: true})
  if (!existsSync(source)) return
  try {
    symlinkSync(
      source,
      target,
      statSync(source).isDirectory() ? 'junction' : 'file',
    )
  } catch {
    if (isLinkTo(target, source)) return
    cpSync(source, target, {recursive: true})
  }
}

function isLinkTo(path: string, source: string): boolean {
  const stats = lstatSync(path, {throwIfNoEntry: false})
  return stats?.isSymbolicLink() === true && readlinkSync(path) === source
}

export function expandSkillCommand(skill: Skill, args: string): string {
  const body = stripFrontmatter(readFileSync(skill.filePath, 'utf8')).trim()
  const block = `<skill name="${skill.name}" location="${skill.filePath}">\nReferences are relative to ${skill.baseDir}.\n\n${body}\n</skill>`
  return args ? `${block}\n\n${args}` : block
}

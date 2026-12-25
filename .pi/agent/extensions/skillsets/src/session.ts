import {createHash} from 'node:crypto'
import {
  type Skillset,
  type SkillsetConfig,
  type SkillsetContent,
  type SkillsetStore,
  type Variation,
} from './store.ts'

export interface SessionCopy extends SkillsetContent {
  edited: boolean
  base?: string
}

export interface SessionState {
  version: 2
  name?: string
  copies: Record<string, SessionCopy>
}

export type SkillsetStatus =
  'saved' | 'edited' | 'outdated' | 'conflict' | 'unsaved'

export interface SessionSkillset extends Skillset {
  status: SkillsetStatus
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isCopy(value: unknown): value is SessionCopy {
  return (
    isObject(value) &&
    typeof value.edited === 'boolean' &&
    Array.isArray(value.skills) &&
    value.skills.every(skill => typeof skill === 'string') &&
    isObject(value.variations) &&
    Object.values(value.variations).every(
      variation =>
        isObject(variation) &&
        typeof variation.text === 'string' &&
        typeof variation.base === 'string',
    )
  )
}

function fingerprint({skills, variations}: SkillsetContent): string {
  const sorted = Object.keys(variations)
    .sort()
    .map(skill => [skill, variations[skill]?.text, variations[skill]?.base])
  return createHash('sha256')
    .update(JSON.stringify([skills, sorted]))
    .digest('hex')
}

export function emptyState(name?: string): SessionState {
  return {version: 2, copies: {}, ...(name && {name})}
}

export function parseState(data: unknown): SessionState {
  if (!isObject(data)) return emptyState()
  const state = emptyState(
    typeof data.name === 'string' ? data.name : undefined,
  )
  if (!isObject(data.copies)) return state
  for (const [name, copy] of Object.entries(data.copies)) {
    if (isCopy(copy)) state.copies[name] = structuredClone(copy)
  }
  return state
}

export class SessionSkillsets {
  private state = emptyState()

  constructor(
    private readonly store: SkillsetStore,
    private readonly onChange: (state: SessionState) => void,
  ) {}

  get active(): string | undefined {
    return this.state.name
  }

  snapshot(): SessionState {
    return structuredClone(this.state)
  }

  restore(state: SessionState): void {
    const {name} = state
    this.state = structuredClone(state)
    if (!name || this.state.copies[name]) return
    this.state = {...this.state, name: undefined}
    this.state = {...this.state, copies: this.withCopy(name), name}
  }

  config(): SkillsetConfig {
    return this.store.config()
  }

  list(): SessionSkillset[] {
    const saved = this.store.list().map(skillset => skillset.name)
    return [...new Set([...saved, ...Object.keys(this.state.copies)])]
      .sort()
      .map(name => this.get(name))
      .filter(skillset => skillset !== undefined)
  }

  get(name: string): SessionSkillset | undefined {
    const copy = this.copy(name)
    if (!copy) {
      const saved = this.store.get(name)
      return saved && {...saved, status: 'saved'}
    }
    return {
      name,
      skills: copy.skills,
      variations: Object.keys(copy.variations).sort(),
      status: this.status(name, copy),
      ...(copy.description && {description: copy.description}),
    }
  }

  use(name: string): void {
    this.change({name, copies: this.withCopy(name)})
  }

  create(name: string, copyFrom?: string): void {
    this.assertAvailable(name)
    const source = copyFrom ? this.content(copyFrom) : undefined
    this.setCopy(name, {
      skills: [],
      variations: {},
      ...source,
      edited: true,
    })
  }

  rename(from: string, to: string): void {
    if (from === to) return
    this.assertAvailable(to)
    if (this.store.has(from)) this.store.rename(from, to)
    const {[from]: copy, ...copies} = this.state.copies
    this.change({
      name: this.active === from ? to : this.active,
      copies: copy ? {...copies, [to]: copy} : copies,
    })
  }

  delete(name: string): void {
    if (this.store.has(name)) this.store.delete(name)
    const {[name]: _, ...copies} = this.state.copies
    this.change({
      name: this.active === name ? undefined : this.active,
      copies,
    })
  }

  setSkills(name: string, change: (patterns: string[]) => string[]): void {
    const content = this.content(name)
    this.edit(name, {...content, skills: change(content.skills)})
  }

  readVariation(skillset: string, skill: string): Variation {
    const variation = this.content(skillset).variations[skill]
    if (!variation) throw new Error(`${skillset} has no variation of ${skill}`)
    return variation
  }

  writeVariation(skillset: string, skill: string, variation: Variation): void {
    const content = this.content(skillset)
    this.edit(skillset, {
      ...content,
      variations: {...content.variations, [skill]: variation},
    })
  }

  deleteVariation(skillset: string, skill: string): void {
    const content = this.content(skillset)
    const {[skill]: _, ...variations} = content.variations
    this.edit(skillset, {...content, variations})
  }

  save(name: string): void {
    const copy = this.copy(name)
    if (!copy) return
    this.store.replace(name, copy)
    this.setCopy(name, {...copy, edited: false, base: fingerprint(copy)})
  }

  saveAsDefault(name: string): void {
    if (this.get(name)?.status !== 'outdated') this.save(name)
    this.store.setDefault(name)
  }

  revert(name: string): void {
    this.setCopy(name, this.savedCopy(name))
  }

  prepareGenerated(skill: string, key: string): string {
    return this.store.prepareGenerated(skill, key)
  }

  private copy(name: string): SessionCopy | undefined {
    return Object.hasOwn(this.state.copies, name)
      ? this.state.copies[name]
      : undefined
  }

  private content(name: string): SkillsetContent {
    return this.copy(name) ?? this.store.read(name)
  }

  private status(name: string, copy: SessionCopy): SkillsetStatus {
    if (!this.store.has(name)) return 'unsaved'
    const saved = this.savedFingerprint(name)
    if (saved === fingerprint(copy)) return 'saved'
    if (!copy.edited) return 'outdated'
    return saved === undefined || saved === copy.base ? 'edited' : 'conflict'
  }

  private savedFingerprint(name: string): string | undefined {
    try {
      return fingerprint(this.store.read(name))
    } catch {
      return undefined
    }
  }

  private savedCopy(name: string): SessionCopy {
    const content = this.store.read(name)
    return {...content, edited: false, base: fingerprint(content)}
  }

  private withCopy(name: string): Record<string, SessionCopy> {
    const copies = this.withoutUnusedCopies(name)
    const existing = copies[name]
    if (existing?.edited) return copies
    if (existing && !this.store.has(name)) return copies
    return {...copies, [name]: this.savedCopy(name)}
  }

  private withoutUnusedCopies(
    used: string | undefined,
  ): Record<string, SessionCopy> {
    return Object.fromEntries(
      Object.entries(this.state.copies).filter(
        ([name, copy]) => copy.edited || name === used,
      ),
    )
  }

  private edit(name: string, content: SkillsetContent): void {
    const saved = this.savedFingerprint(name)
    const base = this.copy(name)?.base ?? saved
    const edited = saved !== fingerprint(content)
    this.setCopy(name, {...content, edited, ...(base && {base})})
  }

  private setCopy(name: string, copy: SessionCopy): void {
    this.state = {
      ...this.state,
      copies: {...this.state.copies, [name]: copy},
    }
    this.change({
      name: this.active,
      copies: this.withoutUnusedCopies(this.active),
    })
  }

  private change({name, copies}: Omit<SessionState, 'version'>): void {
    const next: SessionState = {version: 2, copies, ...(name && {name})}
    this.state = next
    this.onChange(this.snapshot())
  }

  private assertAvailable(name: string): void {
    const error =
      this.store.nameError(name) ??
      (this.copy(name) ? `${name} already exists` : undefined)
    if (error) throw new Error(error)
  }
}

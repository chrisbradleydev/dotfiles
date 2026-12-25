import type {
  KeybindingsManager,
  Skill,
  Theme,
} from '@earendil-works/pi-coding-agent'
import {formatSkillsForPrompt} from '@earendil-works/pi-coding-agent'
import {
  type Component,
  type Focusable,
  fuzzyFilter,
  Input,
  matchesKey,
  type TUI,
  truncateToWidth,
} from '@earendil-works/pi-tui'
import type {DiffLine} from './merge.ts'
import {NameSuggestions, uniqueName} from './names.ts'
import {isEnabled, namedSkills, setEnabled} from './patterns.ts'
import {
  type DiffSummary,
  type EffectiveVariation,
  loadVariation,
  previewSkills,
  summarizeDiff,
} from './resolve.ts'
import type {
  SessionSkillset,
  SessionSkillsets,
  SkillsetStatus,
} from './session.ts'
import {normalizeName} from './store.ts'
import {
  diffStat,
  fit,
  type Hint,
  type Keybinding,
  keyLabel,
  spread,
  wrapClamped,
  wrapHints,
} from './ui.ts'

type Pane = 'skillsets' | 'skills'

interface NamePrompt {
  action: 'create' | 'copy' | 'rename'
  source?: string
  input: Input
  suggestions: NameSuggestions
}

interface SkillRow {
  name: string
  skill?: Skill
}

interface VariationInfo extends EffectiveVariation {
  diff: DiffSummary
}

export interface ManagerOptions {
  tui: TUI
  theme: Theme
  keybindings: KeybindingsManager
  store: SessionSkillsets
  skills: Skill[]
  activate: (name: string) => void
  vary: (skillset: string, skill: Skill) => Promise<void>
  close: () => void
}

const STATUS_FACTS: Record<Exclude<SkillsetStatus, 'saved'>, string> = {
  edited: 'edited in this session',
  outdated: 'the saved version is newer',
  conflict: 'edited here, and saved by another session',
  unsaved: 'only in this session',
}
const CHANGE_CONTEXT = 24
const WIDE_LAYOUT = 68
const COMPACT_DETAIL_LINES = 3
const EXPANDED_DETAIL_LINES = 14

function changeStart(
  changes: DiffLine[],
  index: number,
  width: number,
): number {
  const line = changes[index]
  const step = line?.type === 'removed' ? 1 : -1
  let other = index
  while (changes[other]?.type === line?.type) other += step
  const text = line?.text ?? ''
  const counterpart = changes[other]?.text ?? ''
  let common = 0
  while (common < text.length && text[common] === counterpart[common]) common++
  return common > width / 2 ? common - CHANGE_CONTEXT : 0
}

export class SkillsetManager implements Component, Focusable {
  private pane: Pane = 'skillsets'
  private skillsets: SessionSkillset[] = []
  private selectedSkillset: string | undefined
  private selectedSkill: string | undefined
  private readonly filters: Record<Pane, Input>
  private prompt: NamePrompt | undefined
  private confirming: {question: string; run: () => void} | undefined
  private message: {text: string; kind: 'error' | 'accent'} | undefined
  private expanded = false
  private isFocused = false
  private readonly promptTokens = new Map<string, number>()
  private readonly variations = new Map<string, VariationInfo | Error>()

  constructor(private readonly options: ManagerOptions) {
    const placeholderStyle = (text: string) => options.theme.fg('dim', text)
    this.filters = {
      skillsets: new Input({placeholder: 'filter skillsets', placeholderStyle}),
      skills: new Input({placeholder: 'filter skills', placeholderStyle}),
    }
    this.selectedSkillset = options.store.active
    this.refresh()
  }

  get focused(): boolean {
    return this.isFocused
  }

  set focused(value: boolean) {
    this.isFocused = value
    this.focusInput()
  }

  invalidate(): void {}

  private get input(): Input {
    return this.prompt?.input ?? this.filters[this.pane]
  }

  private focusInput(): void {
    this.filters.skillsets.focused = false
    this.filters.skills.focused = false
    this.input.focused = this.isFocused && !this.confirming
  }

  private refresh(): void {
    this.skillsets = this.options.store.list()
    this.promptTokens.clear()
    this.variations.clear()
    if (!this.skillset) this.selectedSkillset = this.skillsets[0]?.name
  }

  private get skillset(): SessionSkillset | undefined {
    return this.skillsets.find(
      skillset => skillset.name === this.selectedSkillset,
    )
  }

  private visibleSkillsets(): SessionSkillset[] {
    const query = this.filters.skillsets.getValue()
    return query
      ? fuzzyFilter(this.skillsets, query, skillset => skillset.name)
      : this.skillsets
  }

  private skillRows(): SkillRow[] {
    const installed = this.options.skills
    const known = new Set(installed.map(skill => skill.name))
    const missing = namedSkills(this.skillset?.skills ?? []).filter(
      name => !known.has(name),
    )
    const rows: SkillRow[] = [
      ...installed.map(skill => ({name: skill.name, skill})),
      ...missing.map(name => ({name})),
    ]
    const query = this.filters.skills.getValue()
    return query ? fuzzyFilter(rows, query, row => row.name) : rows
  }

  private selectedRow(): SkillRow | undefined {
    const rows = this.skillRows()
    return rows.find(row => row.name === this.selectedSkill) ?? rows[0]
  }

  private enabledCount(skillset: SessionSkillset): number {
    return this.options.skills.filter(skill =>
      isEnabled(skillset.skills, skill.name),
    ).length
  }

  private variation(
    skillset: SessionSkillset,
    skill: Skill,
  ): VariationInfo | Error | undefined {
    if (!skillset.variations.includes(skill.name)) return undefined
    const key = `${skillset.name}/${skill.name}`
    const cached = this.variations.get(key)
    if (cached) return cached
    let info: VariationInfo | Error
    try {
      const variation = loadVariation(this.options.store, skillset.name, skill)
      info = {
        ...variation,
        diff: summarizeDiff(variation.original, variation.text),
      }
    } catch (error) {
      info = error instanceof Error ? error : new Error(String(error))
    }
    this.variations.set(key, info)
    return info
  }

  private tokens(skillset: SessionSkillset): number {
    const cached = this.promptTokens.get(skillset.name)
    if (cached !== undefined) return cached
    const healthy = this.options.skills.filter(
      skill => !(this.variation(skillset, skill) instanceof Error),
    )
    const prompt = formatSkillsForPrompt(
      previewSkills(this.options.store, skillset, healthy),
    )
    const tokens = Math.ceil(prompt.length / 4)
    this.promptTokens.set(skillset.name, tokens)
    return tokens
  }

  handleInput(data: string): void {
    this.message = undefined
    try {
      this.dispatch(data)
    } catch (error) {
      this.refresh()
      this.fail(error)
    }
    this.focusInput()
    this.options.tui.requestRender()
  }

  private fail(error: unknown): void {
    this.message = {
      text: error instanceof Error ? error.message : String(error),
      kind: 'error',
    }
  }

  private matches(data: string, id: Keybinding): boolean {
    return this.options.keybindings.matches(data, id)
  }

  private dispatch(data: string): void {
    if (this.confirming) return this.handleConfirm(data)
    if (this.prompt) return this.handlePrompt(data, this.prompt)
    if (this.handleShared(data)) return
    const handled =
      this.pane === 'skillsets'
        ? this.handleSkillsets(data)
        : this.handleSkills(data)
    if (!handled) this.handleFilter(data)
  }

  private handleConfirm(data: string): void {
    if (this.matches(data, 'tui.select.confirm')) {
      const {run} = this.confirming ?? {}
      this.confirming = undefined
      run?.()
    } else if (this.matches(data, 'tui.select.cancel')) {
      this.confirming = undefined
    }
  }

  private handlePrompt(data: string, prompt: NamePrompt): void {
    if (this.matches(data, 'tui.select.cancel')) {
      this.prompt = undefined
    } else if (this.matches(data, 'tui.select.confirm')) {
      this.submitName(prompt)
    } else if (
      matchesKey(data, 'shift+tab') ||
      this.matches(data, 'tui.select.up')
    ) {
      prompt.input.setValue(prompt.suggestions.previous())
    } else if (
      matchesKey(data, 'tab') ||
      this.matches(data, 'tui.select.down')
    ) {
      prompt.input.setValue(prompt.suggestions.next())
    } else {
      prompt.input.handleInput(data)
    }
  }

  private handleShared(data: string): boolean {
    if (matchesKey(data, 'ctrl+c') && this.input.getValue()) {
      this.input.setValue('')
    } else if (this.matches(data, 'tui.select.cancel')) {
      this.options.close()
    } else if (this.matches(data, 'tui.select.up')) {
      this.move(-1, true)
    } else if (this.matches(data, 'tui.select.down')) {
      this.move(1, true)
    } else if (this.matches(data, 'tui.select.pageUp')) {
      this.move(-this.listHeight(), false)
    } else if (this.matches(data, 'tui.select.pageDown')) {
      this.move(this.listHeight(), false)
    } else if (this.matches(data, 'tui.input.tab')) {
      this.switchPane(this.pane === 'skillsets' ? 'skills' : 'skillsets')
    } else if (this.matches(data, 'app.tools.expand')) {
      this.expanded = !this.expanded
    } else if (this.matches(data, 'tui.select.confirm')) {
      this.useSelected()
    } else {
      return false
    }
    return true
  }

  private handleSkillsets(data: string): boolean {
    if (matchesKey(data, 'ctrl+n')) {
      this.openPrompt('create')
    } else if (matchesKey(data, 'ctrl+y')) {
      this.openPrompt('copy')
    } else if (this.matches(data, 'app.session.rename')) {
      this.openPrompt('rename')
    } else if (this.matches(data, 'app.session.delete')) {
      this.confirmDeleteSkillset()
    } else if (this.matches(data, 'app.models.save')) {
      this.saveDefault()
    } else if (matchesKey(data, 'right') && !this.input.getValue()) {
      this.switchPane('skills')
    } else {
      return false
    }
    return true
  }

  private handleSkills(data: string): boolean {
    if (matchesKey(data, 'space')) {
      this.toggleSelected()
    } else if (this.matches(data, 'app.models.save')) {
      this.saveSkillset()
    } else if (matchesKey(data, 'ctrl+r')) {
      this.confirmRevert()
    } else if (matchesKey(data, 'ctrl+e')) {
      this.varySelected()
    } else if (this.matches(data, 'app.session.delete')) {
      this.confirmDeleteVariation()
    } else if (this.matches(data, 'app.models.enableAll')) {
      this.setAll(true)
    } else if (this.matches(data, 'app.models.clearAll')) {
      this.setAll(false)
    } else if (matchesKey(data, 'left') && !this.input.getValue()) {
      this.switchPane('skillsets')
    } else {
      return false
    }
    return true
  }

  private handleFilter(data: string): void {
    const before = this.input.getValue()
    this.input.handleInput(data)
    if (this.input.getValue() === before) return
    if (this.pane === 'skillsets') {
      const first = this.visibleSkillsets()[0]
      if (first) this.selectedSkillset = first.name
    } else {
      this.selectedSkill = this.skillRows()[0]?.name
    }
  }

  private move(delta: number, wrap: boolean): void {
    const names =
      this.pane === 'skillsets'
        ? this.visibleSkillsets().map(skillset => skillset.name)
        : this.skillRows().map(row => row.name)
    if (names.length === 0) return
    const selected =
      this.pane === 'skillsets'
        ? this.selectedSkillset
        : this.selectedRow()?.name
    const target = Math.max(0, names.indexOf(selected ?? '')) + delta
    const index = wrap
      ? (target + names.length) % names.length
      : Math.min(names.length - 1, Math.max(0, target))
    if (this.pane === 'skillsets') this.selectedSkillset = names[index]
    else this.selectedSkill = names[index]
  }

  private switchPane(pane: Pane): void {
    if (pane === 'skills' && !this.skillset) return
    this.filters[this.pane].setValue('')
    this.pane = pane
  }

  private useSelected(): void {
    const skillset = this.usableSkillset()
    if (
      this.pane === 'skillsets' &&
      !this.visibleSkillsets().includes(skillset)
    )
      return
    this.options.activate(skillset.name)
    this.options.close()
  }

  private usableSkillset(): SessionSkillset {
    const skillset = this.skillset
    if (!skillset) throw new Error('Create a skillset first')
    if (skillset.error) throw new Error(skillset.error)
    return skillset
  }

  private saveDefault(): void {
    const {name} = this.usableSkillset()
    this.confirmOverwrite(() => {
      this.options.store.saveAsDefault(name)
      this.refresh()
      this.message = {text: `New sessions start with ${name}`, kind: 'accent'}
    })
  }

  private saveSkillset(): void {
    const {name} = this.usableSkillset()
    this.confirmOverwrite(() => {
      this.options.store.save(name)
      this.refresh()
      this.message = {
        text: `Saved ${name}. Other open sessions keep their own version`,
        kind: 'accent',
      }
    })
  }

  private confirmOverwrite(save: () => void): void {
    this.refresh()
    const {name, status} = this.usableSkillset()
    if (status !== 'conflict') return save()
    this.confirming = {
      question: `Another session saved ${name} after you started editing. Overwrite it?`,
      run: save,
    }
  }

  private confirmRevert(): void {
    this.refresh()
    const {name, status} = this.usableSkillset()
    if (status === 'saved') return
    if (status === 'unsaved')
      throw new Error(`${name} has no saved version, ctrl+s saves it`)
    this.confirming = {
      question: `Go back to the saved ${name} in this session?`,
      run: () => {
        this.options.store.revert(name)
        this.refresh()
      },
    }
  }

  private openPrompt(action: NamePrompt['action']): void {
    if (action !== 'create' && !this.skillset) return
    const taken = new Set(this.skillsets.map(skillset => skillset.name))
    const source = action === 'create' ? undefined : this.selectedSkillset
    const first =
      action === 'copy' && source ? uniqueName(source, taken) : source
    const suggestions = new NameSuggestions(taken, first)
    const input = new Input()
    input.setValue(suggestions.current)
    this.prompt = {action, input, suggestions, ...(source && {source})}
  }

  private submitName({action, source, input}: NamePrompt): void {
    const {store} = this.options
    const name = normalizeName(input.getValue())
    if (action === 'rename' && source) {
      store.rename(source, name)
    } else {
      store.create(name, source)
    }
    this.prompt = undefined
    this.filters.skillsets.setValue('')
    this.selectedSkillset = name
    this.refresh()
    if (action !== 'rename') this.switchPane('skills')
  }

  private confirmDeleteSkillset(): void {
    const skillset = this.skillset
    if (!skillset) return
    const count = skillset.variations.length
    const extra = count
      ? ` and its ${count} ${count === 1 ? 'variation' : 'variations'}`
      : ''
    this.confirming = {
      question: `Delete ${skillset.name}${extra}?`,
      run: () => {
        const wasActive = this.options.store.active === skillset.name
        const index = this.skillsets.indexOf(skillset)
        this.options.store.delete(skillset.name)
        this.filters.skillsets.setValue('')
        this.selectedSkillset = (
          this.skillsets[index + 1] ?? this.skillsets[index - 1]
        )?.name
        this.refresh()
        if (!wasActive) return
        this.message = {
          text: 'No skillset in use, so every skill is on',
          kind: 'accent',
        }
      },
    }
  }

  private confirmDeleteVariation(): void {
    const skillset = this.skillset
    const skill = this.selectedRow()?.name
    if (!skillset || !skill || !skillset.variations.includes(skill)) return
    this.confirming = {
      question: `Drop the ${skillset.name} variation of ${skill}?`,
      run: () => {
        this.options.store.deleteVariation(skillset.name, skill)
        this.refresh()
      },
    }
  }

  private changeSkills(change: (patterns: string[]) => string[]): void {
    this.options.store.setSkills(this.usableSkillset().name, change)
    this.refresh()
  }

  private toggleSelected(): void {
    const row = this.selectedRow()
    if (!row) return
    this.selectedSkill = row.name
    const enabled = !isEnabled(this.usableSkillset().skills, row.name)
    this.changeSkills(patterns => setEnabled(patterns, row.name, enabled))
  }

  private setAll(enabled: boolean): void {
    if (!this.input.getValue()) {
      this.changeSkills(() => (enabled ? ['*'] : []))
      return
    }
    const names = this.skillRows().map(row => row.name)
    this.changeSkills(patterns =>
      names.reduce(
        (result, name) => setEnabled(result, name, enabled),
        patterns,
      ),
    )
  }

  private varySelected(): void {
    const {name} = this.usableSkillset()
    const row = this.selectedRow()
    if (!row) return
    if (!row.skill) throw new Error(`${row.name} isn't installed`)
    this.selectedSkill = row.name
    this.options
      .vary(name, row.skill)
      .catch(error => this.fail(error))
      .finally(() => {
        this.refresh()
        this.options.tui.requestRender()
      })
  }

  private listHeight(): number {
    const detail = this.showsDetail() ? this.detailHeight() + 2 : 0
    const available = this.options.tui.terminal.rows - 13 - detail
    const longest = Math.max(
      this.skillsets.length,
      this.options.skills.length,
      3,
    )
    return Math.max(3, Math.min(available, longest, 14))
  }

  private showsDetail(): boolean {
    return this.options.tui.terminal.rows >= 20
  }

  private detailHeight(): number {
    const {rows} = this.options.tui.terminal
    return this.expanded
      ? Math.max(
          COMPACT_DETAIL_LINES,
          Math.min(EXPANDED_DETAIL_LINES, rows - 20),
        )
      : COMPACT_DETAIL_LINES
  }

  render(width: number): string[] {
    const {theme} = this.options
    const inner = Math.max(1, width - 2)
    const border = theme.fg('border', '─'.repeat(Math.max(1, width)))
    const indent = (lines: string[]) => lines.map(line => ` ${line}`)
    const lines = [
      border,
      '',
      ...indent([this.renderTitle(inner)]),
      '',
      ...indent(this.renderBody(inner)),
      '',
      ...(this.showsDetail() ? indent([...this.renderDetail(inner), '']) : []),
      ...indent(this.renderFooter(inner)),
      border,
    ]
    return lines.map(line => truncateToWidth(line, width, ''))
  }

  private renderTitle(width: number): string {
    const {theme} = this.options
    const active = this.options.store.active
    const status = active
      ? `${theme.fg('success', '●')} ${theme.fg('muted', active)}`
      : theme.fg('muted', 'no skillset in use, every skill is on')
    return spread(theme.fg('accent', theme.bold(this.title())), status, width)
  }

  private title(): string {
    if (!this.prompt) return 'Skillsets'
    const {action, source} = this.prompt
    if (action === 'create') return 'New skillset'
    return `${action === 'copy' ? 'Copy' : 'Rename'} ${source}`
  }

  private renderBody(width: number): string[] {
    const height = this.listHeight()
    if (width < WIDE_LAYOUT) {
      return this.pane === 'skillsets'
        ? this.renderSkillsets(width, height)
        : this.renderSkills(width, height)
    }
    const longestName = Math.max(
      12,
      ...this.skillsets.map(skillset => skillset.name.length),
    )
    const leftWidth = Math.min(longestName + 25, Math.floor(width * 0.45))
    const divider = this.options.theme.fg('border', ' │ ')
    const left = this.renderSkillsets(leftWidth, height)
    const right = this.renderSkills(width - leftWidth - 3, height)
    return left.map(
      (line, index) => fit(line, leftWidth) + divider + (right[index] ?? ''),
    )
  }

  private renderSkillsets(width: number, height: number): string[] {
    const {theme, store} = this.options
    const active = this.options.store.active
    const defaultName = this.defaultName(store)
    const visible = this.visibleSkillsets()
    const rows = visible.map(skillset => {
      const selected = skillset.name === this.selectedSkillset
      const dot = skillset.name === active ? theme.fg('success', '● ') : '  '
      const label = this.styleRow(
        skillset.name,
        selected,
        this.pane === 'skillsets',
      )
      const tag =
        (skillset.name === defaultName ? theme.fg('dim', ' default') : '') +
        (skillset.status === 'saved'
          ? ''
          : theme.fg('warning', ` ${skillset.status}`))
      const count = skillset.error
        ? theme.fg('error', 'broken')
        : theme.fg('muted', String(this.enabledCount(skillset)))
      return spread(
        this.cursor(selected, 'skillsets') + dot + label + tag,
        count,
        width,
      )
    })
    const selectedIndex = visible.findIndex(
      skillset => skillset.name === this.selectedSkillset,
    )
    const empty =
      this.skillsets.length === 0 ? 'No skillsets yet' : 'No matching skillsets'
    return [
      this.renderPaneHeader('skillsets', 'All skillsets', width),
      ...this.window(rows, selectedIndex, height, empty),
    ]
  }

  private defaultName(store: SessionSkillsets): string | undefined {
    try {
      return store.config().default
    } catch {
      return undefined
    }
  }

  private renderSkills(width: number, height: number): string[] {
    const {theme} = this.options
    const skillset = this.skillset
    if (!skillset) return ['', ...this.window([], -1, height, '')]
    const selectedName = this.selectedRow()?.name
    const rows = this.skillRows()
    const lines = rows.map(({name, skill}) => {
      const selected = name === selectedName
      const enabled = isEnabled(skillset.skills, name)
      const mark = enabled ? theme.fg('accent', '✓ ') : '  '
      const label = skill
        ? this.styleRow(name, selected, this.pane === 'skills', !enabled)
        : theme.fg('dim', theme.strikethrough(name))
      const tag = skill
        ? this.renderVariationTag(skillset, skill)
        : theme.fg('dim', 'not installed')
      return spread(this.cursor(selected, 'skills') + mark + label, tag, width)
    })
    const heading = `${skillset.name} ${theme.fg('dim', `${this.enabledCount(skillset)} of ${this.options.skills.length} skills`)}`
    const empty =
      this.options.skills.length === 0
        ? 'No skills installed'
        : 'No matching skills'
    return [
      this.renderPaneHeader('skills', heading, width),
      ...this.window(
        lines,
        rows.findIndex(row => row.name === selectedName),
        height,
        empty,
      ),
    ]
  }

  private renderPaneHeader(pane: Pane, heading: string, width: number): string {
    if (this.pane !== pane)
      return fit(this.options.theme.fg('muted', heading), width)
    return this.input.render(width)[0] ?? ''
  }

  private renderVariationTag(skillset: SessionSkillset, skill: Skill): string {
    const {theme} = this.options
    const variation = this.variation(skillset, skill)
    if (!variation) return ''
    if (variation instanceof Error) return theme.fg('error', 'unreadable')
    if (variation.status === 'conflict')
      return theme.fg('warning', 'varied, needs review')
    const {added, removed} = variation.diff
    return `${theme.fg('muted', 'varied')} ${diffStat(theme, added, removed)}`
  }

  private cursor(selected: boolean, pane: Pane): string {
    if (!selected) return '  '
    return this.options.theme.fg(this.pane === pane ? 'accent' : 'dim', '→ ')
  }

  private styleRow(
    text: string,
    selected: boolean,
    focused: boolean,
    off = false,
  ): string {
    const {theme} = this.options
    if (selected && focused) return theme.fg('accent', text)
    if (selected) return theme.bold(text)
    return off ? theme.fg('dim', text) : text
  }

  private window(
    rows: string[],
    selected: number,
    height: number,
    empty: string,
  ): string[] {
    const {theme} = this.options
    if (rows.length === 0)
      return this.pad([theme.fg('muted', `  ${empty}`)], height + 1)
    const overflowing = rows.length > height
    const start = Math.max(
      0,
      Math.min(selected - Math.floor(height / 2), rows.length - height),
    )
    const visible = rows.slice(start, start + height)
    if (overflowing) {
      const position = theme.fg(
        'dim',
        `  (${Math.max(0, selected) + 1}/${rows.length})`,
      )
      return [...visible, position]
    }
    return this.pad(visible, height + 1)
  }

  private pad(lines: string[], height: number): string[] {
    return [
      ...lines,
      ...Array<string>(Math.max(0, height - lines.length)).fill(''),
    ]
  }

  private renderDetail(width: number): string[] {
    const {heading, body} =
      this.pane === 'skillsets'
        ? this.skillsetDetail(width)
        : this.skillDetail(width)
    return this.pad(
      [truncateToWidth(heading, width, '…'), ...body],
      this.detailHeight() + 1,
    )
  }

  private skillsetDetail(width: number): {heading: string; body: string[]} {
    const {theme, skills} = this.options
    const skillset = this.skillset
    if (!skillset) {
      return {
        heading: theme.fg(
          'muted',
          'A skillset is a group of skills that work together.',
        ),
        body: [],
      }
    }
    if (skillset.error) {
      return {
        heading: theme.bold(skillset.name),
        body: wrapClamped(
          theme.fg('error', skillset.error),
          width,
          this.detailHeight(),
        ),
      }
    }
    const facts = [`~${this.tokens(skillset)} prompt tokens`]
    if (skillset.variations.length)
      facts.push(`${skillset.variations.length} varied`)
    if (skillset.status !== 'saved') facts.push(STATUS_FACTS[skillset.status])
    if (skillset.skills.includes('*'))
      facts.push('new skills join automatically')
    const enabled = skills.filter(skill =>
      isEnabled(skillset.skills, skill.name),
    )
    const summary = [
      skillset.description,
      enabled.map(skill => skill.name).join(', '),
    ]
      .filter(Boolean)
      .join('\n')
    return {
      heading: `${theme.bold(skillset.name)}  ${theme.fg('muted', facts.join(' · '))}`,
      body: wrapClamped(theme.fg('muted', summary), width, this.detailHeight()),
    }
  }

  private skillDetail(width: number): {heading: string; body: string[]} {
    const {theme} = this.options
    const skillset = this.skillset
    const row = this.selectedRow()
    if (!skillset || !row) return {heading: '', body: []}
    const height = this.detailHeight()
    const heading = theme.bold(row.name)
    if (!row.skill) {
      const text =
        "This skillset lists a skill that isn't installed here. Press space to remove it."
      return {
        heading,
        body: wrapClamped(theme.fg('muted', text), width, height),
      }
    }
    const variation = this.variation(skillset, row.skill)
    if (!variation) {
      return {
        heading,
        body: wrapClamped(
          theme.fg('muted', row.skill.description),
          width,
          height,
        ),
      }
    }
    if (variation instanceof Error) {
      return {
        heading,
        body: wrapClamped(theme.fg('error', variation.message), width, height),
      }
    }
    return {
      heading: `${heading}  ${this.describeVariation(variation)}`,
      body: this.renderDiff(variation.diff, width, height),
    }
  }

  private describeVariation({status}: VariationInfo): string {
    const {theme} = this.options
    if (status === 'conflict') {
      return theme.fg(
        'warning',
        'the original changed in the same place, ctrl+e to review',
      )
    }
    if (status === 'merged') {
      return theme.fg(
        'muted',
        'varied, with later changes to the original merged in',
      )
    }
    return theme.fg('muted', 'varied')
  }

  private renderDiff(
    {changes}: DiffSummary,
    width: number,
    height: number,
  ): string[] {
    const {theme} = this.options
    if (changes.length === 0) return [theme.fg('muted', 'Same as the original')]
    const overflowing = changes.length > height
    const shown = changes.slice(0, overflowing ? height - 1 : height)
    const lines = shown.map(({type, text}, index) => {
      const added = type === 'added'
      const start = changeStart(changes, index, width)
      const visible = start > 0 ? `…${text.slice(start)}` : text
      const line = `${added ? '+' : '−'} ${visible.replace(/\t/g, '  ')}`
      return truncateToWidth(
        theme.fg(added ? 'toolDiffAdded' : 'toolDiffRemoved', line),
        width,
        '…',
      )
    })
    if (overflowing)
      lines.push(
        theme.fg('dim', `${changes.length - shown.length} more changed lines`),
      )
    return lines
  }

  private renderFooter(width: number): string[] {
    const {theme} = this.options
    const lines = this.confirming
      ? [
          theme.fg('error', this.confirming.question),
          ...wrapHints(theme, this.confirmHints(), width),
        ]
      : wrapHints(theme, this.hints(), width)
    if (this.message) {
      lines.unshift(
        truncateToWidth(
          theme.fg(this.message.kind, this.message.text),
          width,
          '…',
        ),
      )
    }
    return this.pad(lines, 2)
  }

  private confirmHints(): Hint[] {
    return [
      this.hint('tui.select.confirm', 'confirm'),
      this.hint('tui.select.cancel', 'cancel'),
    ]
  }

  private hint(id: Keybinding, label: string): Hint {
    return {key: keyLabel(this.options.keybindings, id), label}
  }

  private hints(): Hint[] {
    if (this.prompt) {
      return [
        {key: 'tab', label: 'another name'},
        {key: 'shift+tab', label: 'previous name'},
        this.hint('tui.editor.deleteToLineStart', 'clear'),
        this.hint('tui.select.confirm', this.prompt.action),
        this.hint('tui.select.cancel', 'cancel'),
      ]
    }
    if (this.pane === 'skillsets') {
      return [
        this.hint('tui.select.confirm', 'use'),
        this.hint('tui.input.tab', 'edit skills'),
        {key: 'ctrl+n', label: 'new'},
        {key: 'ctrl+y', label: 'copy'},
        this.hint('app.session.rename', 'rename'),
        this.hint('app.session.delete', 'delete'),
        this.hint('app.models.save', 'make default'),
        this.hint('app.tools.expand', this.expanded ? 'less' : 'more'),
        this.hint('tui.select.cancel', 'close'),
      ]
    }
    const row = this.selectedRow()
    const varied =
      row !== undefined && this.skillset?.variations.includes(row.name)
    return [
      {key: 'space', label: 'toggle'},
      {key: 'ctrl+e', label: 'vary'},
      ...(varied ? [this.hint('app.session.delete', 'drop variation')] : []),
      ...(this.skillset && this.skillset.status !== 'saved'
        ? [
            this.hint('app.models.save', 'save for new sessions'),
            {key: 'ctrl+r', label: 'use saved'},
          ]
        : []),
      this.hint('app.models.enableAll', 'all'),
      this.hint('app.models.clearAll', 'none'),
      this.hint('app.tools.expand', this.expanded ? 'less' : 'more'),
      this.hint('tui.input.tab', 'skillsets'),
      this.hint('tui.select.confirm', 'use'),
      this.hint('tui.select.cancel', 'close'),
    ]
  }
}

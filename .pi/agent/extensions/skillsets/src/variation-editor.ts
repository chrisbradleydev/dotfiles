import {spawn} from 'node:child_process'
import {mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {
  getSelectListTheme,
  type KeybindingsManager,
  type Theme,
} from '@earendil-works/pi-coding-agent'
import {
  type Component,
  Editor,
  type Focusable,
  type TUI,
  truncateToWidth,
} from '@earendil-works/pi-tui'
import {asEditorText, CONFLICT_MARKER, restoreUntouchedLines} from './merge.ts'
import {skillTextError, summarizeDiff} from './resolve.ts'
import {
  diffStat,
  type Hint,
  type Keybinding,
  keyLabel,
  spread,
  wrapHints,
} from './ui.ts'

const PAGE_UP = '\x1b[5~'

export interface VariationEditorOptions {
  tui: TUI
  theme: Theme
  keybindings: KeybindingsManager
  skillset: string
  skill: string
  original: string
  draft: string
  hasConflicts: boolean
  editorCommand: string
  save: (text: string) => void
  close: () => void
}

export class VariationEditor implements Component, Focusable {
  private readonly editor: Editor
  private readonly initialText: string
  private confirmingDiscard = false
  private error: string | undefined
  private isFocused = false

  constructor(private readonly options: VariationEditorOptions) {
    const {tui, theme, draft} = options
    this.editor = new Editor(tui, {
      borderColor: text => theme.fg('borderMuted', text),
      selectList: getSelectListTheme(),
    })
    this.editor.setText(draft)
    this.initialText = this.editor.getText()
    this.moveToTop()
  }

  get focused(): boolean {
    return this.isFocused
  }

  set focused(value: boolean) {
    this.isFocused = value
    this.editor.focused = value
  }

  invalidate(): void {
    this.editor.invalidate()
  }

  private moveToTop(): void {
    let previous = -1
    while (this.editor.getCursor().line !== previous) {
      previous = this.editor.getCursor().line
      this.editor.handleInput(PAGE_UP)
    }
  }

  private text(): string {
    return restoreUntouchedLines(
      this.options.draft,
      this.editor.getExpandedText(),
    )
  }

  handleInput(data: string): void {
    this.error = undefined
    this.dispatch(data)
    this.options.tui.requestRender()
  }

  private dispatch(data: string): void {
    const matches = (id: Keybinding) =>
      this.options.keybindings.matches(data, id)
    if (this.confirmingDiscard) {
      if (matches('tui.select.confirm')) this.options.close()
      else if (matches('tui.select.cancel')) this.confirmingDiscard = false
    } else if (matches('app.models.save')) {
      this.save()
    } else if (matches('tui.select.cancel')) {
      if (this.editor.getExpandedText() === this.initialText)
        this.options.close()
      else this.confirmingDiscard = true
    } else if (matches('app.editor.external')) {
      void this.openExternalEditor()
    } else if (matches('tui.input.submit')) {
      this.editor.insertTextAtCursor('\n')
    } else {
      this.editor.handleInput(data)
    }
  }

  private save(): void {
    const text = this.text()
    if (CONFLICT_MARKER.test(text)) {
      this.error = 'Resolve the <<<<<<< and >>>>>>> sections before you save'
      return
    }
    this.error = skillTextError(text)
    if (this.error) return
    try {
      this.options.save(text)
      this.options.close()
    } catch (error) {
      this.error = error instanceof Error ? error.message : String(error)
    }
  }

  private async openExternalEditor(): Promise<void> {
    const {tui, editorCommand} = this.options
    const directory = mkdtempSync(join(tmpdir(), 'pi-skillsets-'))
    const path = join(directory, 'SKILL.md')
    try {
      writeFileSync(path, this.text())
      tui.stop()
      const exit = await runEditor(editorCommand, path)
      if (exit === 0) {
        this.editor.setText(readFileSync(path, 'utf8').replace(/\n$/, ''))
        this.moveToTop()
      } else
        this.error = `${editorCommand} exited with ${exit}, so nothing changed`
    } catch (error) {
      this.error = `Can't open ${editorCommand}: ${error instanceof Error ? error.message : error}`
    } finally {
      rmSync(directory, {recursive: true, force: true})
      tui.start()
      tui.requestRender(true)
    }
  }

  render(width: number): string[] {
    const {theme, skill, skillset, original, hasConflicts} = this.options
    const inner = Math.max(1, width - 2)
    const border = theme.fg('border', '─'.repeat(Math.max(1, width)))
    const {added, removed} = summarizeDiff(
      asEditorText(original),
      asEditorText(this.text()),
    )
    const title = `${theme.fg('accent', theme.bold(`Vary ${skill}`))} ${theme.fg('muted', `in ${skillset}`)}`
    const note = hasConflicts
      ? theme.fg(
          'warning',
          'The original changed where you did. Resolve the marked sections, then save.',
        )
      : theme.fg(
          'muted',
          `Only ${skillset} sees your changes. The original file stays as it is.`,
        )
    const lines = [
      border,
      '',
      ` ${spread(title, diffStat(theme, added, removed), inner)}`,
      ` ${truncateToWidth(note, inner, '…')}`,
      '',
      ...this.editor.render(width),
      ...(this.error
        ? [` ${truncateToWidth(theme.fg('error', this.error), inner, '…')}`]
        : []),
      ...(this.confirmingDiscard
        ? [` ${theme.fg('error', 'Discard your changes?')}`]
        : []),
      ...wrapHints(theme, this.hints(), inner).map(line => ` ${line}`),
      border,
    ]
    return lines.map(line => truncateToWidth(line, width, ''))
  }

  private hints(): Hint[] {
    const hint = (id: Keybinding, label: string) => ({
      key: keyLabel(this.options.keybindings, id),
      label,
    })
    if (this.confirmingDiscard) {
      return [
        hint('tui.select.confirm', 'discard'),
        hint('tui.select.cancel', 'keep editing'),
      ]
    }
    return [
      hint('app.models.save', 'save'),
      hint(
        'app.editor.external',
        `open in ${this.options.editorCommand.split(' ')[0]}`,
      ),
      hint('tui.select.cancel', 'cancel'),
    ]
  }
}

function runEditor(command: string, path: string): Promise<number | string> {
  const [program = '', ...args] = command.split(' ')
  return new Promise((resolve, reject) => {
    const child = spawn(program, [...args, path], {
      stdio: 'inherit',
      shell: process.platform === 'win32',
    })
    child.on('error', reject)
    child.on('close', (code, signal) =>
      resolve(code ?? signal ?? 'an unknown error'),
    )
  })
}

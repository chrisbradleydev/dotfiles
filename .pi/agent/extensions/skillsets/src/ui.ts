import type {KeybindingsManager, Theme} from '@earendil-works/pi-coding-agent'
import {
  truncateToWidth,
  visibleWidth,
  wrapTextWithAnsi,
} from '@earendil-works/pi-tui'

export type Keybinding = Parameters<KeybindingsManager['matches']>[1]

export interface Hint {
  key: string
  label: string
}

export function keyLabel(
  keybindings: KeybindingsManager,
  id: Keybinding,
): string {
  const key = String(keybindings.getKeys(id)[0] ?? 'unbound')
  return process.platform === 'darwin' ? key.replace(/\balt\b/, 'option') : key
}

export function fit(text: string, width: number): string {
  const clipped = truncateToWidth(text, Math.max(0, width), '…')
  return clipped + ' '.repeat(Math.max(0, width - visibleWidth(clipped)))
}

export function spread(left: string, right: string, width: number): string {
  const room = width - visibleWidth(right) - 1
  if (room < 8) return fit(left, width)
  return `${fit(left, room)} ${right}`
}

export function wrapHints(
  theme: Theme,
  hints: Hint[],
  width: number,
): string[] {
  const separator = theme.fg('muted', ' · ')
  const lines: string[] = []
  let line = ''
  for (const {key, label} of hints) {
    const hint = theme.fg('dim', key) + theme.fg('muted', ` ${label}`)
    const extended = line ? line + separator + hint : hint
    if (line && visibleWidth(extended) > width) {
      lines.push(line)
      line = hint
    } else {
      line = extended
    }
  }
  if (line) lines.push(line)
  return lines.map(text => truncateToWidth(text, width, '…'))
}

export function wrapClamped(
  text: string,
  width: number,
  maxLines: number,
): string[] {
  const lines = wrapTextWithAnsi(text, Math.max(1, width))
  if (lines.length <= maxLines) return lines
  const kept = lines.slice(0, maxLines)
  kept[maxLines - 1] =
    `${truncateToWidth(kept[maxLines - 1] ?? '', width - 1, '')}…`
  return kept
}

export function diffStat(theme: Theme, added: number, removed: number): string {
  return `${theme.fg('toolDiffAdded', `+${added}`)} ${theme.fg('toolDiffRemoved', `−${removed}`)}`
}

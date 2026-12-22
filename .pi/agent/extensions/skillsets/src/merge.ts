export interface DiffLine {
  type: 'same' | 'added' | 'removed'
  text: string
}

export interface MergeResult {
  text: string
  conflicts: number
}

const MAX_COMPARISONS = 25_000_000
export const CONFLICT_MARKER = /^(<<<<<<<|>>>>>>>)/m

function matchLines(a: string[], b: string[]): Array<[number, number]> {
  let start = 0
  while (start < a.length && start < b.length && a[start] === b[start]) start++
  let endA = a.length
  let endB = b.length
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
    endA--
    endB--
  }

  const pairs: Array<[number, number]> = []
  for (let i = 0; i < start; i++) pairs.push([i, i])
  pairs.push(...longestCommonLines(a, b, start, endA, endB))
  for (let i = 0; endA + i < a.length; i++) pairs.push([endA + i, endB + i])
  return pairs
}

function longestCommonLines(
  a: string[],
  b: string[],
  start: number,
  endA: number,
  endB: number,
): Array<[number, number]> {
  const rows = endA - start
  const columns = endB - start
  if (rows * columns > MAX_COMPARISONS) return []

  const stride = columns + 1
  const lengths = new Uint32Array((rows + 1) * stride)
  const at = (row: number, column: number) =>
    lengths[row * stride + column] ?? 0
  for (let i = rows - 1; i >= 0; i--) {
    for (let j = columns - 1; j >= 0; j--) {
      lengths[i * stride + j] =
        a[start + i] === b[start + j]
          ? at(i + 1, j + 1) + 1
          : Math.max(at(i + 1, j), at(i, j + 1))
    }
  }

  const pairs: Array<[number, number]> = []
  let i = 0
  let j = 0
  while (i < rows && j < columns) {
    if (a[start + i] === b[start + j]) pairs.push([start + i++, start + j++])
    else if (at(i + 1, j) >= at(i, j + 1)) i++
    else j++
  }
  return pairs
}

export function diffLines(before: string, after: string): DiffLine[] {
  const a = before.split('\n')
  const b = after.split('\n')
  const lines: DiffLine[] = []
  let i = 0
  let j = 0
  for (const [nextA, nextB] of [
    ...matchLines(a, b),
    [a.length, b.length] as const,
  ]) {
    while (i < nextA) lines.push({type: 'removed', text: a[i++] ?? ''})
    while (j < nextB) lines.push({type: 'added', text: b[j++] ?? ''})
    if (i < a.length) lines.push({type: 'same', text: a[i] ?? ''})
    i++
    j++
  }
  return lines
}

function sameLines(a: string[], b: string[]): boolean {
  return a.length === b.length && a.every((line, index) => line === b[index])
}

export function merge3(
  base: string,
  variation: string,
  original: string,
): MergeResult {
  const baseLines = base.split('\n')
  const variationLines = variation.split('\n')
  const originalLines = original.split('\n')
  const toVariation = new Map(matchLines(baseLines, variationLines))
  const toOriginal = new Map(matchLines(baseLines, originalLines))

  const merged: string[] = []
  let conflicts = 0
  let b = 0
  let v = 0
  let o = 0
  for (let sync = 0; sync <= baseLines.length; sync++) {
    const atEnd = sync === baseLines.length
    const nextV = atEnd ? variationLines.length : toVariation.get(sync)
    const nextO = atEnd ? originalLines.length : toOriginal.get(sync)
    if (nextV === undefined || nextO === undefined) continue

    const baseChunk = baseLines.slice(b, sync)
    const variationChunk = variationLines.slice(v, nextV)
    const originalChunk = originalLines.slice(o, nextO)
    if (sameLines(variationChunk, baseChunk)) {
      merged.push(...originalChunk)
    } else if (
      sameLines(originalChunk, baseChunk) ||
      sameLines(originalChunk, variationChunk)
    ) {
      merged.push(...variationChunk)
    } else {
      conflicts++
      merged.push(
        '<<<<<<< variation',
        ...variationChunk,
        '=======',
        ...originalChunk,
      )
      merged.push('>>>>>>> original')
    }

    if (!atEnd) merged.push(baseLines[sync] ?? '')
    b = sync + 1
    v = nextV + 1
    o = nextO + 1
  }
  return {text: merged.join('\n'), conflicts}
}

export function asEditorText(text: string): string {
  return text.replace(/\r\n?/g, '\n').replace(/\t/g, '    ')
}

export function restoreUntouchedLines(source: string, edited: string): string {
  const sourceLines = source.split('\n')
  const editedLines = edited.split('\n')
  const comparable = sourceLines.map(line =>
    asEditorText(line.replace(/\r$/, '')),
  )
  for (const [from, to] of matchLines(comparable, editedLines)) {
    editedLines[to] = sourceLines[from] ?? ''
  }
  const text = editedLines.join('\n')
  return source.endsWith('\n') && !text.endsWith('\n') ? `${text}\n` : text
}

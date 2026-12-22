import {describe, expect, test} from 'bun:test'
import {spawnSync} from 'node:child_process'
import {mkdtempSync, rmSync, writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {
  asEditorText,
  diffLines,
  merge3,
  restoreUntouchedLines,
} from '../src/merge.ts'

function seededRandom(seed: number): () => number {
  let state = seed
  return () => {
    state = (state * 1664525 + 1013904223) % 4294967296
    return state / 4294967296
  }
}

function mutate(lines: string[], random: () => number, tag: string): string[] {
  const result = [...lines]
  const edits = 1 + Math.floor(random() * 3)
  for (let i = 0; i < edits; i++) {
    const at = Math.floor(random() * result.length)
    const kind = random()
    if (kind < 0.33) result.splice(at, 1)
    else if (kind < 0.66) result.splice(at, 0, `${tag} inserted ${i}`)
    else result[at] = `${tag} changed ${i}`
  }
  return result
}

function gitMerge(
  directory: string,
  base: string,
  ours: string,
  theirs: string,
) {
  const paths = {
    ours: join(directory, 'o'),
    base: join(directory, 'b'),
    theirs: join(directory, 't'),
  }
  writeFileSync(paths.ours, ours)
  writeFileSync(paths.base, base)
  writeFileSync(paths.theirs, theirs)
  const result = spawnSync('git', [
    'merge-file',
    '-p',
    paths.ours,
    paths.base,
    paths.theirs,
  ])
  return {text: result.stdout.toString(), conflicts: result.status ?? -1}
}

describe('merge3', () => {
  test('agrees with git merge-file on random edits', () => {
    const directory = mkdtempSync(join(tmpdir(), 'skillsets-merge-'))
    const random = seededRandom(7)
    let clean = 0
    let conflicted = 0
    for (let round = 0; round < 300; round++) {
      const base = Array.from({length: 25}, (_, i) => `line ${i}`)
      const text = (lines: string[]) => `${lines.join('\n')}\n`
      const inputs = [
        text(base),
        text(mutate(base, random, 'a')),
        text(mutate(base, random, 'b')),
      ] as const
      const expected = gitMerge(directory, ...inputs)
      const actual = merge3(...inputs)
      expect(actual.conflicts > 0).toBe(expected.conflicts > 0)
      if (expected.conflicts > 0) {
        conflicted++
      } else {
        expect(actual.text).toBe(expected.text)
        clean++
      }
    }
    rmSync(directory, {recursive: true})
    expect(clean).toBeGreaterThan(50)
    expect(conflicted).toBeGreaterThan(10)
  })

  test('marks a real conflict with both sides', () => {
    const {text, conflicts} = merge3(
      'a\nb\nc\n',
      'a\nmine\nc\n',
      'a\ntheirs\nc\n',
    )
    expect(conflicts).toBe(1)
    expect(text).toBe(
      'a\n<<<<<<< variation\nmine\n=======\ntheirs\n>>>>>>> original\nc\n',
    )
  })
})

test('diffLines rebuilds both sides', () => {
  const random = seededRandom(3)
  for (let round = 0; round < 200; round++) {
    const before = Array.from(
      {length: 12},
      () => `l${Math.floor(random() * 5)}`,
    )
    const after = mutate(before, random, 'x')
    const diff = diffLines(before.join('\n'), after.join('\n'))
    expect(
      diff.filter(line => line.type !== 'added').map(line => line.text),
    ).toEqual(before)
    expect(
      diff.filter(line => line.type !== 'removed').map(line => line.text),
    ).toEqual(after)
  }
})

test('a round trip through the editor keeps tabs, CRLF, and the final newline', () => {
  const source = 'one\r\n\ttwo\r\nthree\r\n'
  const shown = asEditorText(source)
  expect(restoreUntouchedLines(source, shown)).toBe(source)
  expect(restoreUntouchedLines(source, shown.trimEnd())).toBe(source)
  expect(restoreUntouchedLines(source, shown.replace('three', '3'))).toBe(
    'one\r\n\ttwo\r\n3\n',
  )
})

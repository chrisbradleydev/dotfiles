import {describe, expect, test} from 'bun:test'
import {isEnabled, namedSkills, setEnabled} from '../src/patterns.ts'

describe('skill patterns', () => {
  test('the last matching pattern wins', () => {
    expect(isEnabled([], 'why')).toBe(false)
    expect(isEnabled(['*'], 'why')).toBe(true)
    expect(isEnabled(['*', '!why'], 'why')).toBe(false)
    expect(isEnabled(['principle-*'], 'principle-no-comments')).toBe(true)
    expect(isEnabled(['principle-*'], 'why')).toBe(false)
    expect(isEnabled(['a.c'], 'abc')).toBe(false)
  })

  test('toggling twice restores the original patterns', () => {
    for (const patterns of [
      [],
      ['*'],
      ['why'],
      ['principle-*', 'land'],
      ['*', '!why'],
    ]) {
      for (const skill of ['why', 'land', 'principle-x']) {
        const before = isEnabled(patterns, skill)
        const flipped = setEnabled(patterns, skill, !before)
        expect(isEnabled(flipped, skill)).toBe(!before)
        expect(setEnabled(flipped, skill, before).toSorted()).toEqual(
          patterns.toSorted(),
        )
      }
    }
  })

  test('only exact names count as named skills', () => {
    expect(namedSkills(['*', '!why', 'land', 'p-*'])).toEqual(['land'])
  })
})
